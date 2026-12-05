import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import { CalendarState } from "../calendar/calendar-state";
import { Calendar } from "../calendar/components/Calendar";
import { TaskDrag } from "../calendar/task-drag";
import { AccountClient } from "../cloud/account";
import { SpaceFiles } from "../files/components/SpaceFiles";
import { FilesState } from "../files/files-state";
import { PushNotifications } from "../cloud/push";
import { ListChannel } from "../cloud/realtime";
import { AddTask } from "./components/AddTask";
import { DoneTasks } from "./components/DoneTasks";
import { HelperSheet } from "./components/HelperSheet";
import { MenuSheet } from "./components/MenuSheet";
import { AgentState } from "../agents/agent-state";
import { AgentSheet } from "../agents/components/AgentSheet";
import { ShareSheet } from "./components/ShareSheet";
import { SpaceList, SpaceSheet, SpacesHeading } from "./components/SpaceList";
import { TaskItem } from "./components/TaskItem";
import { UndoBar } from "./components/UndoBar";
import { HelperState } from "./helper-state";
import { ListState } from "./list-state";
import { ShareState } from "./share-state";
import { SidebarState } from "./sidebar-state";
import { SpaceState } from "./space-state";
import { browserStorage } from "./task-storage";

/** Personal's key for the keyed view below (a group space's is its id). */
const PERSONAL = "personal";

/**
 * prune: a list, open at once, nothing to sign up for. Signed in, it has
 * spaces, the way tldraw has files: Personal, and the shared ones.
 */
export function TaskApp() {
  const storage = browserStorage();
  const client = new AccountClient({ storage });
  onCleanup(() => void client.dispose());
  const spaces = new SpaceState(client, storage);
  const [list, setList] = createSignal<ListState | null>(null);
  const [files, setFiles] = createSignal<FilesState | null>(null);
  const share = new ShareState(client, spaces, list);
  const agents = new AgentState(client);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [switcherOpen, setSwitcherOpen] = createSignal(false);
  const sidebar = new SidebarState(storage);
  onCleanup(sidebar.listen());
  const people = () => spaces.open()?.people ?? 1;

  // One come-back notification a day: asked for as soon as prune opens,
  // stored once there is an account to store it with (after the first task).
  const savePush = () => void client.savePush();
  PushNotifications.askOnOpen(savePush);
  createEffect(() => {
    if (list()?.account()) savePush();
  });

  // Spaces with other people: their changes arrive the moment they are saved.
  const live = createMemo(() => spaces.live() && !!list()?.account());
  createEffect(() => {
    if (!live()) return;
    const channel = new ListChannel(
      () => client.realtimeAccess(),
      () => {
        untrack(list)?.refresh();
        void untrack(files)?.refresh();
      },
    );
    onCleanup(() => channel.close());
  });

  return (
    <div
      class="app has-spaces"
      classList={{ "sidebar-closed": !sidebar.open() }}
    >
      <button
        type="button"
        class="sidebar-toggle"
        aria-label={sidebar.open() ? "Hide spaces" : "Show spaces"}
        aria-controls="space-sidebar"
        aria-expanded={sidebar.open()}
        onClick={() => sidebar.toggle()}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3.5" y="5" width="17" height="14" rx="3" />
          <path d="M9.5 5v14" />
        </svg>
      </button>
      <aside id="space-sidebar" class="space-sidebar">
        <span class="wordmark">
          {/* The prune (scripts/brand/prune-mark.svg), in the text colour. */}
          <svg class="wordmark-mark" viewBox="0 0 100 100" aria-hidden="true">
            <path d="M50 24C71 24 83 42 81 61C79 80 64 90 48 88C30 86 18 72 19 55C20 37 32 24 50 24Z" />
            <path class="wordmark-cut" d="M51 30C43 46 43 68 50 84" />
            <path class="wordmark-stem" d="M50 25C50 18 53 12 59 8" />
          </svg>
          prune
        </span>
        <SpacesHeading onCreate={() => void share.startCreate()} />
        <SpaceList spaces={spaces} />
      </aside>
      <header class="app-header">
        <button
          type="button"
          class="space-button"
          aria-haspopup="dialog"
          onClick={() => setSwitcherOpen(true)}
        >
          <span>{SpaceState.label(spaces.open())}</span>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 10l5 5 5-5" />
          </svg>
        </button>
        {/* Sharing is the point: always in sight, never behind the menu. */}
        <button
          type="button"
          class="header-link share-button"
          aria-label={people() > 1 ? `Shared · ${people()}` : "Share"}
          aria-haspopup="dialog"
          onClick={() => void share.open()}
        >
          Share
          <Show when={people() > 1}>
            <span class="share-count" aria-hidden="true">
              {people()}
            </span>
          </Show>
        </button>
        <button
          type="button"
          class="header-link menu-button"
          aria-haspopup="dialog"
          onClick={() => setMenuOpen(true)}
        >
          Menu
        </button>
      </header>
      {/* One list per space: switching spaces starts that space's list afresh. */}
      <Show keyed when={spaces.current() ?? PERSONAL}>
        {(key) => (
          <SpaceView
            client={client}
            storage={storage}
            space={key === PERSONAL ? null : key}
            spaces={spaces}
            onList={(state, folders) => {
              setList(() => state);
              setFiles(() => folders);
            }}
            onRelease={(state, folders) => {
              setList((current) => (current === state ? null : current));
              setFiles((current) => (current === folders ? null : current));
            }}
          />
        )}
      </Show>
      <ShareSheet share={share} spaces={spaces} />
      <Show when={switcherOpen()}>
        <SpaceSheet
          spaces={spaces}
          onCreate={() => void share.startCreate()}
          onClose={() => setSwitcherOpen(false)}
        />
      </Show>
      <Show when={menuOpen() && list()}>
        {(state) => (
          <MenuSheet
            state={state()}
            onClose={() => setMenuOpen(false)}
            onAgents={() => void agents.show()}
          />
        )}
      </Show>
      <AgentSheet agents={agents} />
    </div>
  );
}

/** One space's list, with its own sync and "Do it for me", and its files. */
function SpaceView(props: {
  client: AccountClient;
  storage: Storage | null;
  space: string | null;
  spaces: SpaceState;
  onList: (state: ListState, files: FilesState) => void;
  onRelease: (state: ListState, files: FilesState) => void;
}) {
  // Fixed for the view's life: another space mounts another view.
  const { client, storage, space, spaces, onList, onRelease } = untrack(() => ({
    ...props,
  }));
  const state = new ListState(client, storage, {
    space,
    onSpaces: (list) => spaces.receive(list),
    onMissing: () => space && spaces.lost(space),
  });
  const helper = new HelperState(client, state, storage);
  const calendar = new CalendarState(state, client);
  const drag = new TaskDrag(calendar);
  const files = new FilesState(client, space);
  onList(state, files);
  onCleanup(() => onRelease(state, files));

  return (
    <>
      <main class="list">
        <h1 class="visually-hidden">{SpaceState.label(props.spaces.open())}</h1>
        <Calendar calendar={calendar} list={state} drag={drag} />
        <AddTask onAdd={(title) => state.add(title)} />
        <Show when={state.notice()}>
          <p class="notice" role="alert">
            {state.notice()}
          </p>
        </Show>
        <ul class="tasks" aria-label="To do">
          <For each={state.todayIds()}>
            {(id) => (
              <TaskItem id={id} state={state} helper={helper} drag={drag} />
            )}
          </For>
        </ul>
        <DoneTasks state={state} />
        <SpaceFiles files={files} />
      </main>
      <UndoBar state={state} />
      <HelperSheet helper={helper} list={state} />
    </>
  );
}
