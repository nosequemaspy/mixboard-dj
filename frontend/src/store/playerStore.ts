import { create } from 'zustand';
import type { SessionItem, SessionFolder, QueueEntry } from '../types';
import { getEffectivePlaybackSettings } from '../types';
import { api } from '../api/http';
import { useSessionStore } from './sessionStore';

interface PlayerStore {
  // Session binding
  sessionId: number | null;
  sessionItems: SessionItem[];
  folders: SessionFolder[];

  // Playback state
  currentItemId: number | null;
  currentSongId: number | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;

  // Tag navigation
  activeTagId: number | null; // what the user is VIEWING
  playbackTagId: number | null; // what is PLAYING — set when user plays a song
  mainPlaylistPosition: number; // saved position when entering a tag

  // Playlist ended state
  playlistEnded: boolean;
  playlistEndedTagName: string | null;

  // Queue
  queue: QueueEntry[];
  queueResumeItemId: number | null; // where to resume after queue is consumed

  // Shuffle
  shuffleEnabled: boolean;
  shuffledOrder: number[]; // indices into filtered items

  // Played tracking (by song_id, not item id)
  playedSongIds: Set<number>;

  // Songs that failed to load (offline/network error) — skipped in getNextItem
  skippedSongIds: Set<number>;

  // Loading state (true while audio is downloading/decoding)
  isLoadingSong: boolean;
  setIsLoadingSong: (loading: boolean) => void;

  // Transition state
  isTransitioning: boolean;
  nextTransitionSongTitle: string | null;
  setTransitionState: (isTransitioning: boolean, nextSongTitle: string | null) => void;

  // Session player mode (embedded in Sessions panel)
  sessionPlayerActive: boolean;
  toggleSessionPlayer: () => void;

  // Restricted mode
  restrictedMode: boolean;
  toggleRestrictedMode: () => void;

  // Actions
  loadSession: (sessionId: number) => void;
  syncFromSessionStore: () => void;
  playItem: (item: SessionItem) => void;
  playNext: () => void;
  playPrevious: () => void;
  setIsPlaying: (playing: boolean) => void;
  setCurrentTime: (time: number) => void;
  setDuration: (duration: number) => void;
  addToQueue: (item: SessionItem) => void;
  removeFromQueue: (index: number) => void;
  moveQueueItem: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  setActiveTag: (tagId: number | null) => void;
  markPlayed: (songId: number) => void;
  resetAllPlayed: () => void;
  skipUnavailableSong: (songId: number) => void;
  clearSkippedSongs: () => void;
  toggleShuffle: () => void;
  dismissPlaylistEnded: () => void;
  replayTag: () => void;
  getNextItem: () => SessionItem | null;
  getPreviousItem: () => SessionItem | null;
  getFilteredItems: () => SessionItem[];
  getPlaybackItems: () => SessionItem[];
  getAllItemsWithSeparators: () => SessionItem[];
  getCurrentPlaybackSpeed: () => number;
}

function fisherYatesShuffle(arr: number[]): number[] {
  const shuffled = [...arr];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

let _lastPersistTime = 0;

export const usePlayerStore = create<PlayerStore>((set, get) => ({
  sessionId: null,
  sessionItems: [],
  folders: [],
  currentItemId: null,
  currentSongId: null,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  activeTagId: null,
  playbackTagId: null,
  mainPlaylistPosition: 0,
  playlistEnded: false,
  playlistEndedTagName: null,
  queue: [],
  queueResumeItemId: null,
  shuffleEnabled: false,
  shuffledOrder: [],
  playedSongIds: new Set(),
  skippedSongIds: new Set(),
  isLoadingSong: false,
  isTransitioning: false,
  nextTransitionSongTitle: null,
  sessionPlayerActive: false,
  restrictedMode: localStorage.getItem('mixboard_restricted') !== 'false',

  setIsLoadingSong: (loading) => set({ isLoadingSong: loading }),

  setTransitionState: (isTransitioning, nextSongTitle) => {
    set({ isTransitioning, nextTransitionSongTitle: nextSongTitle });
  },

  toggleSessionPlayer: () => {
    set(state => ({ sessionPlayerActive: !state.sessionPlayerActive }));
  },

  toggleRestrictedMode: () => {
    set(state => {
      const next = !state.restrictedMode;
      localStorage.setItem('mixboard_restricted', String(next));
      return { restrictedMode: next };
    });
  },

  loadSession: (sessionId) => {
    const sessionStore = useSessionStore.getState();
    const session = sessionStore.activeSession;
    if (session && session.id === sessionId) {
      const items = session.items || [];
      const folders = session.folders || [];
      const playedIds = new Set(
        items.filter(i => i.is_played).map(i => i.song_id)
      );
      // Preserve tags if reloading the same session (e.g. navigating back to Player)
      const currentState = get();
      const isSameSession = currentState.sessionId === sessionId;
      set({
        sessionId,
        sessionItems: items,
        folders,
        playedSongIds: playedIds,
        skippedSongIds: new Set(),
        activeTagId: isSameSession ? currentState.activeTagId : null,
        playbackTagId: isSameSession ? currentState.playbackTagId : null,
        queue: [],
        currentItemId: null,
        currentSongId: null,
        isPlaying: false,
        currentTime: 0,
        duration: 0,
        mainPlaylistPosition: 0,
        playlistEnded: false,
        playlistEndedTagName: null,
      });
    }
  },

  syncFromSessionStore: () => {
    const sessionStore = useSessionStore.getState();
    const state = get();
    if (!sessionStore.activeSession || sessionStore.activeSession.id !== state.sessionId) return;
    const items = sessionStore.activeSession.items || [];
    const folders = sessionStore.activeSession.folders || [];
    set({ sessionItems: items, folders });
  },

  getFilteredItems: () => {
    const { sessionItems, activeTagId } = get();
    if (activeTagId === null) {
      // "Todas" - all items sorted by position, exclude separators
      return sessionItems
        .filter(i => i.song && !i.separator_text)
        .sort((a, b) => a.position - b.position);
    }
    // Tag/folder items sorted by folder_position
    return sessionItems
      .filter(i => (i.folder_ids ?? []).includes(activeTagId) && i.song && !i.separator_text)
      .sort((a, b) => (a.folder_position ?? 0) - (b.folder_position ?? 0));
  },

  getPlaybackItems: () => {
    const { sessionItems, playbackTagId } = get();
    if (playbackTagId === null) {
      return sessionItems
        .filter(i => i.song && !i.separator_text)
        .sort((a, b) => a.position - b.position);
    }
    return sessionItems
      .filter(i => (i.folder_ids ?? []).includes(playbackTagId) && i.song && !i.separator_text)
      .sort((a, b) => (a.folder_position ?? 0) - (b.folder_position ?? 0));
  },

  getAllItemsWithSeparators: () => {
    const { sessionItems, activeTagId } = get();
    if (activeTagId === null) {
      return sessionItems
        .filter(i => (i.song && !i.separator_text) || i.separator_text)
        .sort((a, b) => a.position - b.position);
    }
    return sessionItems
      .filter(i => (i.folder_ids ?? []).includes(activeTagId) && ((i.song && !i.separator_text) || i.separator_text))
      .sort((a, b) => (a.folder_position ?? 0) - (b.folder_position ?? 0));
  },

  playItem: (item) => {
    const { activeTagId } = get();
    set({
      currentItemId: item.id,
      currentSongId: item.song_id,
      isPlaying: true,
      isLoadingSong: true,
      currentTime: 0,
      duration: item.song.duration_seconds,
      queueResumeItemId: null,
      sessionPlayerActive: true,
      playbackTagId: activeTagId,
      playlistEnded: false,
      playlistEndedTagName: null,
    });
    // Regenerate shuffle order for the playback tag
    if (get().shuffleEnabled) {
      const playbackItems = get().getPlaybackItems();
      const unplayedIndices = playbackItems
        .map((it, i) => ({ it, i }))
        .filter(({ it }) => !get().playedSongIds.has(it.song_id))
        .map(({ i }) => i);
      set({ shuffledOrder: fisherYatesShuffle(unplayedIndices) });
    }
  },

  getNextItem: () => {
    const { queue, currentItemId, queueResumeItemId, playedSongIds, skippedSongIds, shuffleEnabled, shuffledOrder } = get();
    const filtered = get().getPlaybackItems();

    // Queue takes priority
    if (queue.length > 0) {
      return queue[0].item;
    }

    if (filtered.length === 0) return null;

    // After queue is consumed, resume from where we were before the queue
    const resumeId = queueResumeItemId ?? currentItemId;
    let currentIndex = filtered.findIndex(i => i.id === resumeId);
    // If current item not found in filtered list (e.g. after resetAllPlayed + reshuffle), start from beginning
    if (currentIndex === -1) currentIndex = 0;

    const isAvailable = (item: SessionItem) =>
      !playedSongIds.has(item.song_id) && !skippedSongIds.has(item.song_id);

    if (shuffleEnabled && shuffledOrder.length > 0) {
      // Find current position in shuffled order
      const shufflePos = shuffledOrder.indexOf(currentIndex);
      // Look forward in shuffled order for unplayed songs
      for (let offset = 1; offset <= shuffledOrder.length; offset++) {
        const nextShufflePos = (shufflePos + offset) % shuffledOrder.length;
        const nextIndex = shuffledOrder[nextShufflePos];
        const item = filtered[nextIndex];
        if (item && isAvailable(item)) {
          return item;
        }
      }
      return null; // All played or skipped
    }

    // Linear order: find next unplayed & not-skipped
    for (let offset = 1; offset <= filtered.length; offset++) {
      const nextIndex = (currentIndex + offset) % filtered.length;
      const item = filtered[nextIndex];
      if (item && isAvailable(item)) {
        return item;
      }
    }
    return null; // All played or skipped
  },

  getPreviousItem: () => {
    const { currentItemId, shuffleEnabled, shuffledOrder } = get();
    const filtered = get().getPlaybackItems();
    if (filtered.length === 0) return null;

    const currentIndex = filtered.findIndex(i => i.id === currentItemId);

    if (shuffleEnabled && shuffledOrder.length > 0) {
      const shufflePos = shuffledOrder.indexOf(currentIndex);
      for (let offset = 1; offset <= shuffledOrder.length; offset++) {
        const prevShufflePos = (shufflePos - offset + shuffledOrder.length) % shuffledOrder.length;
        const prevIndex = shuffledOrder[prevShufflePos];
        const item = filtered[prevIndex];
        if (item) return item;
      }
      return null;
    }

    // Linear: go backwards, allow replaying played songs when going back
    if (currentIndex > 0) {
      return filtered[currentIndex - 1];
    }
    return null;
  },

  playNext: () => {
    const state = get();
    const { queue, currentItemId, queueResumeItemId } = state;

    // Consume from queue first
    if (queue.length > 0) {
      const next = queue[0].item;
      // Save resume position: remember where we were before the queue started
      const resumeId = queueResumeItemId ?? currentItemId;
      set({ queue: queue.slice(1), queueResumeItemId: resumeId });
      // Play without clearing queueResumeItemId (playItem clears it, so set directly)
      set({
        currentItemId: next.id,
        currentSongId: next.song_id,
        isPlaying: true,
        isLoadingSong: true,
        currentTime: 0,
        duration: next.song.duration_seconds,
      });
      return;
    }

    // Queue is empty — getNextItem uses queueResumeItemId to find next song
    const nextItem = state.getNextItem();
    if (nextItem) {
      // Clear resume position and play normally
      set({ queueResumeItemId: null });
      state.playItem(nextItem);
    } else {
      // No more songs — show playlist ended banner
      const { playbackTagId, folders } = get();
      const tagName = playbackTagId !== null
        ? folders.find(f => f.id === playbackTagId)?.name ?? 'etiqueta'
        : 'Todas';
      set({
        isPlaying: false,
        isLoadingSong: false,
        queueResumeItemId: null,
        playlistEnded: true,
        playlistEndedTagName: tagName,
      });
    }
  },

  playPrevious: () => {
    const state = get();
    // If we're more than 3 seconds in, restart current song
    if (state.currentTime > 3) {
      set({ currentTime: 0 });
      return;
    }
    const prevItem = state.getPreviousItem();
    if (prevItem) {
      state.playItem(prevItem);
    }
  },

  setIsPlaying: (playing) => set({ isPlaying: playing }),
  setCurrentTime: (time) => {
    set({ currentTime: time });
    // Throttled persist to sessionStorage for resume-on-reload
    const now = Date.now();
    if (now - _lastPersistTime > 5000) {
      _lastPersistTime = now;
      const { sessionId, currentItemId, currentSongId, playbackTagId } = get();
      if (sessionId && currentItemId) {
        try {
          sessionStorage.setItem('mixboard_resume', JSON.stringify({
            sessionId, currentItemId, currentSongId, currentTime: time,
            playbackTagId, timestamp: now,
          }));
        } catch { /* quota exceeded — ignore */ }
      }
    }
  },
  setDuration: (duration) => set({ duration }),

  addToQueue: (item) => {
    set(state => ({ queue: [...state.queue, { item, source: 'manual' }] }));
  },

  removeFromQueue: (index) => {
    set(state => ({
      queue: state.queue.filter((_, i) => i !== index),
    }));
  },

  moveQueueItem: (fromIndex, toIndex) => {
    set(state => {
      const newQueue = [...state.queue];
      if (fromIndex < 0 || fromIndex >= newQueue.length || toIndex < 0 || toIndex >= newQueue.length) return state;
      const [item] = newQueue.splice(fromIndex, 1);
      newQueue.splice(toIndex, 0, item);
      return { queue: newQueue };
    });
  },

  clearQueue: () => {
    set({ queue: [] });
  },

  setActiveTag: (tagId) => {
    // Only changes the VIEW — does not affect what is currently playing
    set({ activeTagId: tagId });
  },

  markPlayed: (songId) => {
    const state = get();
    const newPlayed = new Set(state.playedSongIds);
    newPlayed.add(songId);
    set({ playedSongIds: newPlayed });

    // Persist to backend
    if (state.sessionId) {
      const password = useSessionStore.getState().getPassword(state.sessionId);
      api.markSongPlayed(state.sessionId, songId, true, password).catch(() => {});
    }
  },

  resetAllPlayed: () => {
    const state = get();
    set({ playedSongIds: new Set(), playlistEnded: false, playlistEndedTagName: null });

    if (state.sessionId) {
      const password = useSessionStore.getState().getPassword(state.sessionId);
      api.resetAllPlayed(state.sessionId, password).catch(() => {});
    }

    // Regenerate shuffle based on playback tag
    if (state.shuffleEnabled) {
      const playbackItems = get().getPlaybackItems();
      const indices = playbackItems.map((_, i) => i);
      set({ shuffledOrder: fisherYatesShuffle(indices) });
    }
  },

  skipUnavailableSong: (songId: number) => {
    const newSkipped = new Set(get().skippedSongIds);
    newSkipped.add(songId);
    set({ skippedSongIds: newSkipped });
  },

  clearSkippedSongs: () => {
    if (get().skippedSongIds.size > 0) {
      set({ skippedSongIds: new Set() });
    }
  },

  toggleShuffle: () => {
    const state = get();
    const newEnabled = !state.shuffleEnabled;
    if (newEnabled) {
      const playbackItems = state.getPlaybackItems();
      const unplayedIndices = playbackItems
        .map((item, i) => ({ item, i }))
        .filter(({ item }) => !state.playedSongIds.has(item.song_id))
        .map(({ i }) => i);
      set({
        shuffleEnabled: true,
        shuffledOrder: fisherYatesShuffle(unplayedIndices),
      });
    } else {
      set({ shuffleEnabled: false, shuffledOrder: [] });
    }
  },

  dismissPlaylistEnded: () => {
    set({ playlistEnded: false, playlistEndedTagName: null });
  },

  replayTag: () => {
    get().resetAllPlayed();
    // Start playing the first song again
    const playbackItems = get().getPlaybackItems();
    if (playbackItems.length > 0) {
      get().playItem(playbackItems[0]);
    }
  },

  getCurrentPlaybackSpeed: () => {
    const { currentItemId, sessionItems } = get();
    if (!currentItemId) return 1.0;
    const item = sessionItems.find(i => i.id === currentItemId);
    if (!item) return 1.0;
    return getEffectivePlaybackSettings(item).playback_speed;
  },
}));

// Resume state for reload recovery
const RESUME_MAX_AGE = 4 * 60 * 60 * 1000; // 4 hours

export interface ResumeState {
  sessionId: number;
  currentItemId: number;
  currentSongId: number;
  currentTime: number;
  playbackTagId: number | null;
  timestamp: number;
}

export function getResumeState(sessionId: number): ResumeState | null {
  try {
    const raw = sessionStorage.getItem('mixboard_resume');
    if (!raw) return null;
    const data: ResumeState = JSON.parse(raw);
    if (data.sessionId !== sessionId) return null;
    if (Date.now() - data.timestamp > RESUME_MAX_AGE) return null;
    return data;
  } catch {
    return null;
  }
}

export function clearResumeState() {
  sessionStorage.removeItem('mixboard_resume');
}
