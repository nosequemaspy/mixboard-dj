import { useState, useRef, useEffect, useMemo } from 'react';
import type { SessionData, SessionItem } from '../../types';
import { getEffectivePlaybackSettings } from '../../types';
import { api } from '../../api/http';
import { Button } from '../shared/Button';
import { SessionSongList } from './SessionSongList';
import { TagSidebar } from './FolderChips';
import { SuggestionReview } from './SuggestionReview';
import { NowPlaying } from '../player/NowPlaying';
import { DeckABView } from '../player/DeckABView';
import { PlayerControls } from '../player/PlayerControls';
import { QueueSection } from '../player/QueueSection';
import { usePlayerStore } from '../../store/playerStore';
import { useSessionStore } from '../../store/sessionStore';
import { useOfflineStore } from '../../store/offlineStore';
import { OfflineDownloadBar } from '../player/OfflineDownloadBar';

interface SessionDetailProps {
  session: SessionData;
  password?: string;
  onUpdate: () => void;
  onAddSong: () => void;
  onDuplicate: () => void;
}

type Tab = 'songs' | 'suggestions' | 'notes';

function timeAgo(dateStr: string): string {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  const diff = Math.floor((now - then) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function formatDuration(seconds: number): string {
  if (!seconds || !isFinite(seconds)) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function SessionNowPlaying() {
  const isTransitioning = usePlayerStore(s => s.isTransitioning);
  const nextTransitionSongTitle = usePlayerStore(s => s.nextTransitionSongTitle);

  return (
    <div>
      {isTransitioning && nextTransitionSongTitle && (
        <div className="px-4 pt-3 pb-1 flex items-center gap-2">
          <span className="relative flex h-2.5 w-2.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-accent" />
          </span>
          <span className="text-xs text-accent font-medium truncate">
            Transicionando a {nextTransitionSongTitle}...
          </span>
        </div>
      )}
      <NowPlaying />
    </div>
  );
}

function SessionTimeInfo({ items, selectedItemId, activeFolder }: { items: SessionData['items']; selectedItemId?: number | null; activeFolder?: number | null }) {
  const currentItemId = usePlayerStore(s => s.currentItemId);
  const currentTime = usePlayerStore(s => s.currentTime);
  const playedSongIds = usePlayerStore(s => s.playedSongIds);

  const { withTransitions, withoutTransitions, remaining } = useMemo(() => {
    let withTrans = 0;
    let withoutTrans = 0;
    let rem = 0;
    let foundCurrent = false;

    const songItems = items
      .filter(i => i.song && !i.separator_text)
      .sort((a, b) => a.position - b.position);

    for (let i = 0; i < songItems.length; i++) {
      const item = songItems[i];
      const eff = getEffectivePlaybackSettings(item);
      const start = eff.start_time;
      const end = eff.end_time ?? item.song.duration_seconds;
      const speed = eff.playback_speed;
      const transitionDuration = eff.transition_duration;

      const effectiveDuration = Math.max(0, end - start);
      const adjustedDuration = speed > 0 ? effectiveDuration / speed : effectiveDuration;

      // Without transitions: raw duration
      withoutTrans += item.song.duration_seconds;

      // With transitions: adjusted duration minus overlap with next
      const overlap = i < songItems.length - 1 ? transitionDuration : 0;
      withTrans += Math.max(0, adjustedDuration - overlap);

      // Remaining time
      if (item.id === currentItemId) {
        foundCurrent = true;
        const currentRemaining = Math.max(0, adjustedDuration - (currentTime - start) / (speed > 0 ? speed : 1));
        rem += Math.max(0, currentRemaining - overlap);
      } else if (foundCurrent && !playedSongIds.has(item.song_id)) {
        rem += Math.max(0, adjustedDuration - overlap);
      }
    }

    return { withTransitions: withTrans, withoutTransitions: withoutTrans, remaining: rem };
  }, [items, currentItemId, currentTime, playedSongIds]);

  // Accumulated time up to selected song
  const accumulatedTime = useMemo(() => {
    if (!selectedItemId) return null;
    let visibleItems: SessionData['items'];
    if (activeFolder != null) {
      visibleItems = items
        .filter(i => i.song && !i.separator_text && (i.folder_ids ?? []).includes(activeFolder))
        .sort((a, b) => (a.folder_position ?? 0) - (b.folder_position ?? 0));
    } else {
      visibleItems = items
        .filter(i => i.song && !i.separator_text)
        .sort((a, b) => a.position - b.position);
    }
    let acc = 0;
    for (const item of visibleItems) {
      acc += item.song.duration_seconds;
      if (item.id === selectedItemId) return acc;
    }
    return null;
  }, [items, selectedItemId, activeFolder]);

  return (
    <div className="px-4 py-1.5 border-t border-border flex items-center gap-3 text-[11px] text-text-muted font-mono flex-wrap">
      <span title="Con transiciones (ajustado por velocidad y crossfade)">
        Con trans: {formatDuration(withTransitions)}
      </span>
      <span title="Sin transiciones (duracion original)">
        Sin trans: {formatDuration(withoutTransitions)}
      </span>
      {currentItemId && (
        <span className="text-accent" title="Tiempo restante desde cancion actual">
          Restante: {formatDuration(remaining)}
        </span>
      )}
      {accumulatedTime != null && (
        <span className="text-accent" title="Tiempo acumulado hasta la canción seleccionada">
          Acumulado: {formatDuration(accumulatedTime)}
        </span>
      )}
    </div>
  );
}

export function SessionDetail({ session, password, onUpdate, onAddSong, onDuplicate }: SessionDetailProps) {
  const [activeTab, setActiveTab] = useState<Tab>('songs');
  const [activeFolder, setActiveFolder] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteSending, setNoteSending] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<number>>(new Set());
  const downloadRef = useRef<HTMLDivElement>(null);

  const playerActive = usePlayerStore(s => s.sessionPlayerActive);
  const restrictedMode = usePlayerStore(s => s.restrictedMode);
  const currentItemId = usePlayerStore(s => s.currentItemId);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);

  const activeDownload = useOfflineStore(s => s.activeDownload);
  const cachedSessions = useOfflineStore(s => s.cachedSessions);
  const isSessionCached = !!cachedSessions[session.id];
  const cachedMeta = cachedSessions[session.id];
  const totalSongs = session.items.filter(i => i.song && !i.separator_text).length;
  const cachedCount = cachedMeta?.cachedSongIds?.length ?? 0;
  const isFullyCached = cachedCount >= totalSongs && totalSongs > 0;

  const handleDownloadOffline = () => {
    if (activeDownload) return;
    useOfflineStore.getState().downloadSession(session.id);
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Sync selected item from player's current song
  useEffect(() => {
    if (playerActive && currentItemId) {
      setSelectedItemId(currentItemId);
    }
  }, [playerActive, currentItemId]);

  // Sync playerStore.activeTagId → local activeFolder (e.g. when remote changes tag)
  const playerActiveTagId = usePlayerStore(s => s.activeTagId);
  useEffect(() => {
    if (playerActive && playerActiveTagId !== activeFolder) {
      setActiveFolder(playerActiveTagId);
    }
  }, [playerActive, playerActiveTagId]);

  // Reset activeFolder when session changes
  useEffect(() => {
    setActiveFolder(null);
  }, [session.id]);

  const selectedItem = useMemo(() => {
    if (!selectedItemId) return null;
    const item = session.items.find(i => i.id === selectedItemId);
    if (!item) return null;
    return { id: item.id, songTitle: item.song.title, folderIds: item.folder_ids ?? [] };
  }, [selectedItemId, session.items]);

  // When player mode is toggled on, sync the session into PlayerStore
  useEffect(() => {
    if (playerActive && session) {
      const playerSessionId = usePlayerStore.getState().sessionId;
      const activeSessionId = useSessionStore.getState().activeSessionId;
      if (activeSessionId && playerSessionId !== activeSessionId) {
        usePlayerStore.getState().loadSession(activeSessionId);
      }
    }
  }, [playerActive, session]);

  // Close download dropdown on outside click
  useEffect(() => {
    if (!downloadOpen) return;
    const handler = (e: MouseEvent) => {
      if (downloadRef.current && !downloadRef.current.contains(e.target as Node)) {
        setDownloadOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [downloadOpen]);

  const handleExportSession = async (folderIds?: number[]) => {
    if (downloading) return;
    setDownloadOpen(false);
    setDownloadProgress(0);
    setDownloading(true);
    try {
      await api.exportSession(session.id, folderIds, (pct) => setDownloadProgress(pct));
    } catch {
      // ignore
    } finally {
      setDownloading(false);
      setDownloadProgress(0);
      setSelectedFolderIds(new Set());
    }
  };

  const toggleFolderSelection = (folderId: number) => {
    setSelectedFolderIds(prev => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const handleResetPlayed = async () => {
    try {
      await api.resetAllPlayed(session.id, password);
      onUpdate();
    } catch {
      // ignore
    }
  };

  const shareUrl = `${window.location.origin}/s/${session.share_code}`;
  const pendingCount = session.suggestions.filter(s => s.status === 'pending').length;
  const notesCount = session.notes?.length || 0;
  const folders = session.folders || [];

  const folderItemCounts = useMemo(() => {
    const counts: Record<number, number> = {};
    for (const item of session.items) {
      for (const fid of (item.folder_ids ?? [])) {
        counts[fid] = (counts[fid] || 0) + 1;
      }
    }
    return counts;
  }, [session.items]);

  // Calculate total playback duration per folder (accounting for edits and transitions)
  const folderDurations = useMemo(() => {
    const durations: Record<number, number> = {};
    // Group items by folder, sorted by folder_position
    const folderItems: Record<number, SessionItem[]> = {};
    for (const item of session.items) {
      if (!item.song || item.separator_text) continue;
      for (const fid of (item.folder_ids ?? [])) {
        if (!folderItems[fid]) folderItems[fid] = [];
        folderItems[fid].push(item);
      }
    }
    for (const [fid, items] of Object.entries(folderItems)) {
      const sorted = items.sort((a, b) => (a.folder_position ?? 0) - (b.folder_position ?? 0));
      let total = 0;
      for (let i = 0; i < sorted.length; i++) {
        const eff = getEffectivePlaybackSettings(sorted[i]);
        const start = eff.start_time;
        const end = eff.end_time ?? sorted[i].song.duration_seconds;
        const speed = eff.playback_speed > 0 ? eff.playback_speed : 1;
        const songDur = Math.max(0, (end - start) / speed);
        total += songDur;
        // Subtract transition overlap (songs play simultaneously during transition)
        if (i < sorted.length - 1 && eff.transition_type !== 'cut') {
          total -= eff.transition_duration / speed;
        }
      }
      durations[Number(fid)] = Math.max(0, total);
    }
    return durations;
  }, [session.items]);

  const copyLink = () => {
    navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
  };

  const handleDeleteNote = async (noteId: number) => {
    try {
      await api.deleteNote(session.id, noteId, password);
      onUpdate();
    } catch {
      // ignore
    }
  };

  const handleCreateNote = async () => {
    if (!noteText.trim() || noteSending) return;
    setNoteSending(true);
    try {
      await api.createNote(session.id, { content: noteText.trim(), author_name: 'DJ' });
      setNoteText('');
      onUpdate();
    } catch {
      // ignore
    } finally {
      setNoteSending(false);
    }
  };

  const handleCreateFolder = async (name: string, color: string) => {
    try {
      await api.createSessionFolder(session.id, { name, color }, password);
      onUpdate();
    } catch {
      // ignore
    }
  };

  const handleDeleteFolder = async (folderId: number) => {
    try {
      await api.deleteSessionFolder(session.id, folderId, password);
      if (activeFolder === folderId) setActiveFolder(null);
      onUpdate();
    } catch {
      // ignore
    }
  };

  const handleRenameFolder = async (folderId: number, name: string, color: string) => {
    try {
      await api.updateSessionFolder(session.id, folderId, { name, color }, password);
      onUpdate();
    } catch {
      // ignore
    }
  };

  const handleAssignTag = async (itemId: number, folderId: number) => {
    await api.assignItemFolder(session.id, itemId, folderId, password);
    onUpdate();
  };

  const handleAssignTagAtPosition = async (itemId: number, folderId: number, position: 'start' | 'end') => {
    const item = session.items.find(i => i.id === itemId);
    if (!item) return;
    const isAssigned = (item.folder_ids ?? []).includes(folderId);

    // If not assigned yet, assign first (adds to end by default)
    if (!isAssigned) {
      await api.assignItemFolder(session.id, itemId, folderId, password);
    }

    // Get items in this folder, sorted by folder_position
    const folderItems = session.items
      .filter(i => (i.folder_ids ?? []).includes(folderId) || i.id === itemId)
      .sort((a, b) => (a.folder_position ?? 0) - (b.folder_position ?? 0));

    // Build new order: remove itemId from current position, insert at start or end
    const otherIds = folderItems.filter(i => i.id !== itemId).map(i => i.id);
    const newOrder = position === 'start' ? [itemId, ...otherIds] : [...otherIds, itemId];

    await api.reorderFolderItems(session.id, folderId, newOrder, password);

    // Navigate to the folder so the user sees the result
    setActiveFolder(folderId);
    onUpdate();
  };

  const handleTogglePlayer = () => {
    usePlayerStore.getState().toggleSessionPlayer();
  };

  const handleToggleRestricted = () => {
    usePlayerStore.getState().toggleRestrictedMode();
  };

  return (
    <div className="flex-1 flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border">
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-text-primary">{session.name}</h3>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="text-[10px] text-text-muted font-mono">{session.share_code}</span>
            {session.is_public && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-success/20 text-success">public</span>
            )}
            {session.has_password && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/20 text-accent">locked</span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {/* Offline download button */}
          <button
            onClick={handleDownloadOffline}
            disabled={!!activeDownload}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium min-h-[32px] transition-colors ${
              isFullyCached
                ? 'bg-success/20 text-success'
                : activeDownload
                ? 'bg-blue-500/20 text-blue-400 opacity-60'
                : 'bg-blue-500/20 text-blue-400 hover:bg-blue-500/30'
            }`}
            title={isFullyCached ? `${cachedCount} canciones en cache` : activeDownload ? 'Descargando...' : 'Descargar toda la sesion para uso offline'}
          >
            {isFullyCached ? (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            ) : activeDownload ? (
              <svg className="animate-spin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" strokeDasharray="31.4 31.4" strokeLinecap="round" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            )}
            {isFullyCached ? 'Offline' : isSessionCached ? `${cachedCount}/${totalSongs}` : 'Offline'}
          </button>
          {/* Player mode toggle */}
          <button
            onClick={handleTogglePlayer}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium min-h-[32px] transition-colors ${
              playerActive
                ? 'bg-accent/20 text-accent hover:bg-accent/30'
                : 'bg-bg-tertiary text-text-muted hover:text-text-primary'
            }`}
            title={playerActive ? 'Desactivar modo player' : 'Activar modo player'}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
            Player
          </button>
          {/* Restricted/Editable toggle (only visible when player is active) */}
          {playerActive && (
            <button
              onClick={handleToggleRestricted}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium min-h-[32px] transition-colors ${
                restrictedMode
                  ? 'bg-red-500/15 text-red-400 hover:bg-red-500/25'
                  : 'bg-green-500/15 text-green-400 hover:bg-green-500/25'
              }`}
            >
              {restrictedMode ? (
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 9.9-1" />
                </svg>
              )}
              {restrictedMode ? 'Restringido' : 'Editable'}
            </button>
          )}
          {/* Download dropdown */}
          <div className="relative" ref={downloadRef}>
            <button
              onClick={() => { setDownloadOpen(o => !o); setSelectedFolderIds(new Set()); }}
              disabled={downloading}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium min-h-[32px] bg-bg-tertiary text-text-muted hover:text-text-primary transition-colors disabled:opacity-50"
              title="Descargar sesión"
            >
              {downloading ? (
                <svg className="animate-spin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10" strokeDasharray="31.4 31.4" strokeLinecap="round" />
                </svg>
              ) : (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              )}
              <svg width="8" height="8" viewBox="0 0 24 24" fill="currentColor"><path d="M7 10l5 5 5-5z" /></svg>
            </button>
            {downloadOpen && (
              <div className="absolute right-0 top-full mt-1 z-50 min-w-[240px] bg-bg-primary border border-border rounded-lg shadow-lg py-1">
                {/* Full session download */}
                <button
                  onClick={() => handleExportSession()}
                  className="w-full text-left px-3 py-2 text-xs text-text-primary hover:bg-bg-tertiary transition-colors font-medium"
                >
                  Descargar sesión completa
                </button>
                {folders.length > 0 && (
                  <>
                    <div className="border-t border-border my-1" />
                    <div className="px-3 py-1">
                      <span className="text-[10px] text-text-muted uppercase tracking-wider">Etiquetas</span>
                    </div>
                    {folders.map(f => (
                      <div key={f.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-bg-tertiary transition-colors">
                        {/* Checkbox for multi-select */}
                        <button
                          onClick={() => toggleFolderSelection(f.id)}
                          className={`w-3.5 h-3.5 rounded border flex-shrink-0 flex items-center justify-center transition-colors ${
                            selectedFolderIds.has(f.id) ? 'bg-accent border-accent' : 'border-border hover:border-text-muted'
                          }`}
                        >
                          {selectedFolderIds.has(f.id) && (
                            <svg width="8" height="8" viewBox="0 0 16 16" fill="white">
                              <path d="M13.78 4.22a.75.75 0 010 1.06l-7.25 7.25a.75.75 0 01-1.06 0L2.22 9.28a.75.75 0 011.06-1.06L6 10.94l6.72-6.72a.75.75 0 011.06 0z"/>
                            </svg>
                          )}
                        </button>
                        <span
                          className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                          style={{ backgroundColor: f.color }}
                        />
                        {/* Click label to toggle selection */}
                        <button
                          onClick={() => toggleFolderSelection(f.id)}
                          className="flex-1 text-left text-xs text-text-primary truncate"
                        >
                          {f.name}
                        </button>
                        {/* Individual download button */}
                        <button
                          onClick={() => handleExportSession([f.id])}
                          className="p-1 text-text-muted hover:text-accent transition-colors flex-shrink-0"
                          title={`Descargar solo ${f.name}`}
                        >
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                          </svg>
                        </button>
                      </div>
                    ))}
                    {/* Download selected folders button */}
                    {selectedFolderIds.size > 0 && (
                      <>
                        <div className="border-t border-border my-1" />
                        <div className="px-3 py-1.5">
                          <button
                            onClick={() => handleExportSession(Array.from(selectedFolderIds))}
                            className="w-full py-2 rounded-md text-xs font-medium bg-accent/20 text-accent hover:bg-accent/30 transition-colors"
                          >
                            Descargar {selectedFolderIds.size} etiqueta{selectedFolderIds.size > 1 ? 's' : ''} juntas
                          </button>
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          {/* Download progress bar */}
          {downloading && (
            <div className="flex items-center gap-2 px-2">
              <div className="w-20 h-1.5 bg-bg-tertiary rounded-full overflow-hidden">
                <div
                  className="h-full bg-accent rounded-full transition-all duration-300"
                  style={{ width: `${downloadProgress}%` }}
                />
              </div>
              <span className="text-[10px] text-accent font-mono tabular-nums">{downloadProgress}%</span>
            </div>
          )}
          <Button size="sm" variant="ghost" onClick={copyLink}>
            {copied ? 'Copied!' : 'Copy Link'}
          </Button>
          <Button size="sm" variant="ghost" onClick={onDuplicate}>Duplicate</Button>
          <Button size="sm" variant="primary" onClick={onAddSong}>Add Song</Button>
        </div>
      </div>

      {/* Offline download progress */}
      {activeDownload && <OfflineDownloadBar />}

      {/* Player UI (when active) */}
      {playerActive && (
        <>
          <div className="flex-shrink-0 border-b border-border">
            {restrictedMode ? <DeckABView /> : <SessionNowPlaying />}
          </div>
          <div className="flex-shrink-0 border-b border-border bg-bg-secondary">
            <PlayerControls />
          </div>
        </>
      )}

      {/* Tabs */}
      <div className="flex border-b border-border px-4">
        <button
          onClick={() => setActiveTab('songs')}
          className={`px-3 py-1.5 text-xs font-medium border-b-2 transition-colors ${
            activeTab === 'songs'
              ? 'border-accent text-accent'
              : 'border-transparent text-text-muted hover:text-text-primary'
          }`}
        >
          Songs ({session.items.length})
        </button>
        <button
          onClick={() => setActiveTab('notes')}
          className={`px-3 py-1.5 text-xs font-medium border-b-2 transition-colors ${
            activeTab === 'notes'
              ? 'border-accent text-accent'
              : 'border-transparent text-text-muted hover:text-text-primary'
          }`}
        >
          Notas
          {notesCount > 0 && (
            <span className="ml-1.5 inline-flex items-center justify-center min-w-[16px] h-4 text-[10px] font-bold rounded-full bg-accent/20 text-accent px-1">
              {notesCount}
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveTab('suggestions')}
          className={`px-3 py-1.5 text-xs font-medium border-b-2 transition-colors relative ${
            activeTab === 'suggestions'
              ? 'border-accent text-accent'
              : 'border-transparent text-text-muted hover:text-text-primary'
          }`}
        >
          Suggestions
          {pendingCount > 0 && (
            <span className="ml-1.5 inline-flex items-center justify-center w-4 h-4 text-[10px] font-bold rounded-full bg-danger text-white">
              {pendingCount}
            </span>
          )}
        </button>
      </div>

      {/* Queue (when player active and on songs tab) */}
      {playerActive && activeTab === 'songs' && (
        <div className="flex-shrink-0">
          <QueueSection />
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-hidden">
        {activeTab === 'songs' ? (
          <div className="flex h-full">
            {/* Tag sidebar */}
            <TagSidebar
              folders={folders}
              activeFolder={activeFolder}
              onFolderChange={setActiveFolder}
              totalItems={session.items.length}
              folderItemCounts={folderItemCounts}
              folderDurations={folderDurations}
              onCreate={handleCreateFolder}
              onDelete={handleDeleteFolder}
              onRename={handleRenameFolder}
              selectedItem={selectedItem}
              onAssignTag={handleAssignTag}
              onAssignTagAtPosition={handleAssignTagAtPosition}
            />
            {/* Song list */}
            <div className="flex-1 min-w-0">
              <SessionSongList
                items={session.items}
                sessionId={session.id}
                password={password}
                onUpdate={onUpdate}
                folders={folders}
                activeFolder={activeFolder}
                playerActive={playerActive}
                selectedItemId={selectedItemId}
                onSelectItem={setSelectedItemId}
                onAssignTag={handleAssignTag}
                onResetPlayed={handleResetPlayed}
              />
            </div>
          </div>
        ) : activeTab === 'notes' ? (
          <div className="h-full flex flex-col">
            {/* Note creation form */}
            <div className="px-3 pt-3 pb-2 border-b border-border/30">
              <div className="flex gap-2">
                <textarea
                  value={noteText}
                  onChange={e => setNoteText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleCreateNote(); }}
                  placeholder="Write a note... (Ctrl+Enter to send)"
                  rows={2}
                  className="flex-1 bg-bg-primary border border-border/60 rounded-md px-3 py-1.5 text-xs text-text-primary placeholder:text-text-muted/50 focus:outline-none focus:border-accent/60 resize-none transition-colors"
                />
                <button
                  onClick={handleCreateNote}
                  disabled={!noteText.trim() || noteSending}
                  className="self-end px-3 py-1.5 rounded-md bg-accent hover:bg-accent-hover disabled:opacity-30 text-white text-xs font-medium transition-colors"
                >
                  {noteSending ? '...' : 'Add'}
                </button>
              </div>
            </div>
            {/* Notes list */}
            <div className="flex-1 overflow-y-auto p-3">
              {(session.notes || []).length > 0 ? (
                <div className="space-y-2">
                  {session.notes.map(note => (
                    <div key={note.id} className="bg-bg-primary border border-border/50 rounded-lg p-3 group">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs font-medium text-accent">{note.author_name}</span>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-text-muted">{timeAgo(note.created_at)}</span>
                          <button
                            onClick={() => handleDeleteNote(note.id)}
                            className="text-[10px] text-danger opacity-0 group-hover:opacity-100 transition-opacity"
                          >
                            delete
                          </button>
                        </div>
                      </div>
                      <p className="text-sm text-text-primary whitespace-pre-wrap break-words">{note.content}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="h-full flex items-center justify-center text-text-muted text-sm">
                  No notes yet
                </div>
              )}
            </div>
          </div>
        ) : (
          <SuggestionReview
            suggestions={session.suggestions}
            sessionId={session.id}
            password={password}
            onUpdate={onUpdate}
          />
        )}
      </div>

      {/* Time info (when player active or song selected, on songs tab) */}
      {(playerActive || selectedItemId) && activeTab === 'songs' && (
        <div className="flex-shrink-0">
          <SessionTimeInfo items={session.items} selectedItemId={selectedItemId} activeFolder={activeFolder} />
        </div>
      )}
    </div>
  );
}
