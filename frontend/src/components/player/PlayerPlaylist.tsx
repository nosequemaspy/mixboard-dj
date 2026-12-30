import { useState, useMemo, useRef, useEffect } from 'react';
import { usePlayerStore, getResumeState, clearResumeState } from '../../store/playerStore';
import { useSessionStore } from '../../store/sessionStore';
import { useOfflineStore } from '../../store/offlineStore';
import { QueueSection } from './QueueSection';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import type { SessionItem, SessionFolder } from '../../types';
import { getEffectivePlaybackSettings, matchesSearch } from '../../types';
import { api } from '../../api/http';
import { getPlaybackEngine } from '../../hooks/usePlaybackEngine';
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable, arrayMove } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

const TAG_COLORS = ['#6366f1', '#f43f5e', '#10b981', '#f59e0b', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6'];

function formatTime(seconds: number): string {
  if (!seconds || !isFinite(seconds)) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatDuration(seconds: number): string {
  if (!seconds || !isFinite(seconds)) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function SortableSongRow({ item, isPlayed, isCurrent, isNext, songIndex, folders, restrictedMode, totalItems, isFirst, isLast, onPlay, onAddToQueue, onSetSeparator, onMoveUp, onMoveDown, onMoveToPosition, onRemove, isSelected, onSelect, downloadMode, isCheckedForDownload, onToggleDownload, isCached }: {
  item: SessionItem;
  isPlayed: boolean;
  isCurrent: boolean;
  isNext: boolean;
  songIndex: number;
  folders: SessionFolder[];
  restrictedMode: boolean;
  totalItems: number;
  isFirst: boolean;
  isLast: boolean;
  onPlay: (item: SessionItem) => void;
  onAddToQueue: (item: SessionItem) => void;
  onSetSeparator: (itemId: number, text: string | null) => void;
  onMoveUp: (itemId: number) => void;
  onMoveDown: (itemId: number) => void;
  onMoveToPosition: (itemId: number, pos: number) => void;
  onRemove: (itemId: number) => void;
  isSelected?: boolean;
  onSelect?: (itemId: number) => void;
  downloadMode?: boolean;
  isCheckedForDownload?: boolean;
  onToggleDownload?: (itemId: number) => void;
  isCached?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: item.id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const [posMenuOpen, setPosMenuOpen] = useState(false);
  const [posInput, setPosInput] = useState('');
  const posMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!posMenuOpen) return;
    const close = (e: MouseEvent) => {
      if (posMenuRef.current && !posMenuRef.current.contains(e.target as Node)) setPosMenuOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [posMenuOpen]);

  const submitPosMove = () => {
    const val = parseInt(posInput, 10);
    if (!isNaN(val) && val >= 1 && val <= totalItems) {
      onMoveToPosition(item.id, val);
      setPosMenuOpen(false);
    }
  };

  const displayPos = songIndex + 1;

  return (
    <div ref={setNodeRef} style={style}>
      <div
        onClick={() => downloadMode ? onToggleDownload?.(item.id) : onSelect?.(item.id)}
        className={`flex items-center gap-1.5 px-2 py-2 transition-colors group/row cursor-pointer ${
          downloadMode && isCheckedForDownload
            ? 'bg-accent/10 ring-1 ring-inset ring-accent/40'
            : isCurrent
              ? 'bg-accent/10'
              : isSelected
                ? 'bg-accent/5 ring-1 ring-inset ring-accent/40'
                : isNext
                  ? 'bg-accent/5 border-l-2 border-l-accent/40'
                  : 'hover:bg-bg-tertiary'
        }`}
      >
        {/* Download checkbox */}
        {downloadMode && (
          <div className="flex-shrink-0 flex items-center justify-center w-5">
            <div className={`w-4 h-4 rounded border-2 flex items-center justify-center transition-colors ${
              isCheckedForDownload ? 'bg-accent border-accent' : 'border-text-muted/40'
            }`}>
              {isCheckedForDownload && (
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                  <path d="M3.5 8.5l3 3 6-6" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              )}
            </div>
          </div>
        )}

        {/* Drag handle — only in editable mode */}
        {!restrictedMode && !downloadMode && (
          <div {...attributes} {...listeners} className="cursor-grab active:cursor-grabbing text-text-muted/40 hover:text-text-muted px-1 flex-shrink-0 touch-none">
            <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
              <circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/>
              <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
              <circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/>
            </svg>
          </div>
        )}

        {/* Up/Down arrows — only in editable mode */}
        {!restrictedMode && !downloadMode && (
          <div className="flex flex-col gap-0 sm:opacity-0 sm:group-hover/row:opacity-100 transition-opacity">
            <button
              onClick={() => onMoveUp(item.id)}
              disabled={isFirst}
              className="text-text-muted hover:text-text-primary disabled:opacity-20 disabled:cursor-default transition-colors p-0 leading-none"
              title="Mover arriba"
            >
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                <path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
            <button
              onClick={() => onMoveDown(item.id)}
              disabled={isLast}
              className="text-text-muted hover:text-text-primary disabled:opacity-20 disabled:cursor-default transition-colors p-0 leading-none"
              title="Mover abajo"
            >
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
          </div>
        )}

        {/* Position indicator — clickable in edit mode */}
        {!restrictedMode ? (
          <div className="relative w-7 text-center flex-shrink-0" ref={posMenuRef}>
            <button
              onClick={() => { setPosInput(String(displayPos)); setPosMenuOpen(!posMenuOpen); }}
              className="text-xs text-text-muted hover:text-accent w-full tabular-nums transition-colors"
              title="Mover a posicion..."
            >
              {isCurrent ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="inline text-accent">
                  <path d="M8 5v14l11-7z" />
                </svg>
              ) : isNext ? (
                <span className="text-accent/60 text-[10px] font-bold uppercase">SIG</span>
              ) : displayPos}
            </button>
            {posMenuOpen && (
              <div
                className="absolute left-0 top-full mt-1 z-50 bg-bg-secondary/95 backdrop-blur-sm border border-border/60 rounded-lg shadow-xl py-1 min-w-[180px]"
                onClick={e => e.stopPropagation()}
              >
                <button
                  onClick={() => { onMoveToPosition(item.id, 1); setPosMenuOpen(false); }}
                  className="w-full text-left px-3 py-2 text-xs text-text-primary hover:bg-bg-hover transition-colors flex items-center gap-2"
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 3h8M8 7v6M5 10l3-3 3 3"/>
                  </svg>
                  Mover al primer lugar
                </button>
                <button
                  onClick={() => { onMoveToPosition(item.id, totalItems); setPosMenuOpen(false); }}
                  className="w-full text-left px-3 py-2 text-xs text-text-primary hover:bg-bg-hover transition-colors flex items-center gap-2"
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 13h8M8 3v6M5 6l3 3 3-3"/>
                  </svg>
                  Mover al ultimo lugar
                </button>
                <div className="mx-2 my-1 border-t border-border/30" />
                <div className="px-3 py-2">
                  <label className="text-[10px] text-text-muted mb-1.5 block">Mover a posicion:</label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={totalItems}
                      value={posInput}
                      onChange={e => setPosInput(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') submitPosMove(); if (e.key === 'Escape') setPosMenuOpen(false); }}
                      autoFocus
                      className="flex-1 w-0 bg-bg-primary border border-border/60 rounded px-2 py-1.5 text-xs text-text-primary focus:outline-none focus:border-accent/60 tabular-nums"
                      placeholder="Ej: 45"
                    />
                    <button
                      onClick={submitPosMove}
                      className="text-xs px-3 py-1.5 rounded bg-accent/20 text-accent hover:bg-accent/30 transition-colors font-medium"
                    >
                      Ir
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="w-7 text-center flex-shrink-0">
            {isCurrent ? (
              <span className="text-accent text-sm font-bold">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="inline">
                  <path d="M8 5v14l11-7z" />
                </svg>
              </span>
            ) : isNext ? (
              <span className="text-accent/60 text-[10px] font-bold uppercase">SIG</span>
            ) : (
              <span className={`text-xs font-mono ${isPlayed ? 'text-text-muted/40' : 'text-text-muted'}`}>
                {displayPos}
              </span>
            )}
          </div>
        )}

        {/* Song info — tappable to play */}
        <button
          onClick={() => onPlay(item)}
          className={`flex-1 text-left min-w-0 min-h-[44px] flex flex-col justify-center ${
            isPlayed && !isCurrent && !isNext ? 'opacity-40' : ''
          }`}
        >
          <p className={`text-sm truncate ${
            isCurrent ? 'text-accent font-medium' : isNext ? 'text-text-primary font-medium' : 'text-text-primary'
          } ${isPlayed && !isCurrent ? 'line-through' : ''}`}>
            {item.song.title}
          </p>
          <p className="text-xs text-text-muted truncate">{item.song.artist}</p>
        </button>

        {/* Duration */}
        <span className={`text-xs font-mono flex-shrink-0 ${isPlayed ? 'text-text-muted/40' : 'text-text-muted'}`}>
          {formatTime(item.song.duration_seconds)}
        </span>

        {/* Separator toggle */}
        <button
          onClick={e => { e.stopPropagation(); onSetSeparator(item.id, item.separator_text ? null : 'Separador'); }}
          className={`p-1.5 min-w-[28px] min-h-[28px] flex items-center justify-center rounded transition-colors flex-shrink-0 sm:opacity-0 sm:group-hover/row:opacity-100 ${
            item.separator_text ? 'bg-cyan-400/20 text-cyan-400' : 'text-text-muted/40 hover:text-cyan-400'
          }`}
          title={item.separator_text ? 'Quitar separador' : 'Agregar separador arriba'}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
            <line x1="2" y1="4" x2="14" y2="4" /><line x1="2" y1="8" x2="14" y2="8" /><line x1="2" y1="12" x2="14" y2="12" />
          </svg>
        </button>

        {/* Cache indicator + Tag dots */}
        <span className="flex items-center gap-0.5 shrink-0">
          {isCached && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-green-400 shrink-0"
              style={{ boxShadow: '0 0 4px rgba(74,222,128,0.4)' }}
              title="Disponible offline"
            />
          )}
          {(() => {
            const itemFolders = folders.filter(f => (item.folder_ids ?? []).includes(f.id));
            return itemFolders.map(f => (
              <span
                key={f.id}
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: f.color, boxShadow: `0 0 4px ${f.color}40` }}
                title={f.name}
              />
            ));
          })()}
        </span>

        {/* Add to queue */}
        <button
          onClick={() => onAddToQueue(item)}
          className="p-2 text-text-muted hover:text-accent transition-colors min-w-[36px] min-h-[36px] flex items-center justify-center flex-shrink-0"
          title="Agregar a la cola"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>

        {/* Delete button — only in editable mode */}
        {!restrictedMode && (
          <button
            onClick={() => onRemove(item.id)}
            className="p-1.5 text-text-muted/40 hover:text-danger transition-colors min-w-[28px] min-h-[28px] flex items-center justify-center flex-shrink-0 sm:opacity-0 sm:group-hover/row:opacity-100"
            title="Eliminar de la sesion"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <line x1="4" y1="4" x2="12" y2="12" />
              <line x1="12" y1="4" x2="4" y2="12" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

export function PlayerPlaylist() {
  const activeTagId = usePlayerStore(s => s.activeTagId);
  const playbackTagId = usePlayerStore(s => s.playbackTagId);
  const folders = usePlayerStore(s => s.folders);
  const sessionId = usePlayerStore(s => s.sessionId);
  const currentItemId = usePlayerStore(s => s.currentItemId);
  const isPlaying = usePlayerStore(s => s.isPlaying);
  const playedSongIds = usePlayerStore(s => s.playedSongIds);
  const currentTime = usePlayerStore(s => s.currentTime);
  const restrictedMode = usePlayerStore(s => s.restrictedMode);
  const playlistEnded = usePlayerStore(s => s.playlistEnded);
  const playlistEndedTagName = usePlayerStore(s => s.playlistEndedTagName);
  const [resumeBanner, setResumeBanner] = useState<{ songTitle: string; time: number } | null>(null);
  const [confirmAction, setConfirmAction] = useState<{ title: string; message: string; action: () => void } | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [creatingTag, setCreatingTag] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState(TAG_COLORS[0]);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [downloadMode, setDownloadMode] = useState(false);
  const [selectedForDownload, setSelectedForDownload] = useState<Set<number>>(new Set());
  const [isExporting, setIsExporting] = useState(false);
  const [offlineMenuOpen, setOfflineMenuOpen] = useState(false);
  const offlineMenuRef = useRef<HTMLDivElement>(null);
  const cachedSessions = useOfflineStore(s => s.cachedSessions);
  const activeDownload = useOfflineStore(s => s.activeDownload);
  const cachedSongIds = useOfflineStore(s => s.cachedSongIdsSet);
  const sessionItems = usePlayerStore(s => s.sessionItems);
  const offlineCachedMeta = sessionId ? cachedSessions[sessionId] : null;
  const offlineCachedCount = offlineCachedMeta?.cachedSongIds?.length ?? 0;
  const offlineTotalSongs = sessionItems.filter(i => i.song && !i.separator_text).length;
  const offlineFullyCached = offlineCachedMeta != null && offlineCachedCount >= offlineTotalSongs && offlineTotalSongs > 0;

  useEffect(() => {
    if (creatingTag && tagInputRef.current) tagInputRef.current.focus();
  }, [creatingTag]);

  // Clear download selection when tag changes
  useEffect(() => {
    setSelectedForDownload(new Set());
  }, [activeTagId]);


  // Check for resume state on mount
  useEffect(() => {
    if (!sessionId) return;
    const resume = getResumeState(sessionId);
    if (resume) {
      const item = usePlayerStore.getState().sessionItems.find(i => i.id === resume.currentItemId);
      if (item) {
        setResumeBanner({ songTitle: item.song.title, time: resume.currentTime });
      }
    }
  }, [sessionId]);

  // Warn on close while playing
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (usePlayerStore.getState().isPlaying) {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  // Close offline menu on click outside
  useEffect(() => {
    if (!offlineMenuOpen) return;
    const close = (e: MouseEvent) => {
      if (offlineMenuRef.current && !offlineMenuRef.current.contains(e.target as Node)) setOfflineMenuOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [offlineMenuOpen]);

  const filteredItems = usePlayerStore.getState().getFilteredItems();
  const allItemsWithSeparators = usePlayerStore.getState().getAllItemsWithSeparators();
  const searchedItems = useMemo(() =>
    filteredItems.filter(item => matchesSearch(search, item.song.title, item.song.artist)),
    [filteredItems, search]
  );

  // Build display list: songs with separators inserted at correct positions
  const displayItems = useMemo(() => {
    if (search) return searchedItems.map(item => ({ type: 'song' as const, item }));
    const result: Array<{ type: 'song'; item: SessionItem } | { type: 'separator'; text: string; id: number }> = [];
    for (const item of allItemsWithSeparators) {
      if (item.separator_text) {
        result.push({ type: 'separator', text: item.separator_text, id: item.id });
      } else {
        result.push({ type: 'song', item });
      }
    }
    return result;
  }, [allItemsWithSeparators, search, searchedItems]);

  // For dnd-kit: only song item IDs (separators are not draggable)
  const sortableIds = useMemo(() =>
    displayItems.filter(e => e.type === 'song').map(e => (e as { type: 'song'; item: SessionItem }).item.id),
    [displayItems]
  );

  const nextUpItem = currentItemId ? usePlayerStore.getState().getNextItem() : null;

  // Calculate total playlist time
  const { totalDuration, totalRemaining } = useMemo(() => {
    let total = 0;
    let remaining = 0;
    let foundCurrent = false;
    const currentIdx = filteredItems.findIndex(i => i.id === currentItemId);

    for (let i = 0; i < filteredItems.length; i++) {
      const item = filteredItems[i];
      const eff = getEffectivePlaybackSettings(item);
      const start = eff.start_time;
      const end = eff.end_time ?? item.song.duration_seconds;
      const effectiveDuration = Math.max(0, end - start);
      const speed = eff.playback_speed;
      const adjustedDuration = speed > 0 ? effectiveDuration / speed : effectiveDuration;

      total += adjustedDuration;

      if (i === currentIdx) {
        foundCurrent = true;
        const currentRemaining = Math.max(0, adjustedDuration - (currentTime - start) / (speed > 0 ? speed : 1));
        remaining += currentRemaining;
      } else if (foundCurrent && !playedSongIds.has(item.song_id)) {
        remaining += adjustedDuration;
      }
    }

    return { totalDuration: total, totalRemaining: remaining };
  }, [filteredItems, currentItemId, currentTime, playedSongIds]);

  // Accumulated time up to selected song (simple sum of full durations)
  const accumulatedTime = useMemo(() => {
    if (!selectedItemId) return null;
    let acc = 0;
    for (const item of filteredItems) {
      acc += item.song.duration_seconds;
      if (item.id === selectedItemId) return acc;
    }
    return null;
  }, [filteredItems, selectedItemId]);

  const getPassword = () => {
    if (!sessionId) return undefined;
    return useSessionStore.getState().getPassword(sessionId);
  };

  const refreshSession = async () => {
    if (!sessionId) return;
    await useSessionStore.getState().fetchActiveSession(sessionId);
    usePlayerStore.getState().syncFromSessionStore();
  };

  const handleTagClick = (tagId: number | null) => {
    usePlayerStore.getState().setActiveTag(tagId);
  };


  const handleTagChipClick = (folderId: number, _e: React.MouseEvent) => {
    // Always navigate to the tag — assignment is done via Session Editor
    handleTagClick(folderId);
  };

  const handlePlayItem = (item: SessionItem) => {
    if (item.id === currentItemId) return;
    if (restrictedMode) {
      setConfirmAction({
        title: 'Reproducir cancion',
        message: `Reproducir "${item.song.title}"?`,
        action: () => usePlayerStore.getState().playItem(item),
      });
      return;
    }
    usePlayerStore.getState().playItem(item);
  };

  const handleAddToQueue = (item: SessionItem) => {
    if (restrictedMode) {
      setConfirmAction({
        title: 'Agregar a la cola',
        message: `Agregar "${item.song.title}" a la cola?`,
        action: () => {
          usePlayerStore.getState().addToQueue(item);
          setToastMessage(`"${item.song.title}" agregada a la cola`);
          setTimeout(() => setToastMessage(null), 2500);
        },
      });
      return;
    }
    usePlayerStore.getState().addToQueue(item);
  };

  const handleResetPlayed = () => {
    if (restrictedMode) {
      setConfirmAction({
        title: 'Reactivar canciones',
        message: 'Reactivar todas las canciones reproducidas?',
        action: () => usePlayerStore.getState().resetAllPlayed(),
      });
      return;
    }
    usePlayerStore.getState().resetAllPlayed();
  };

  const handleSetSeparator = async (itemId: number, text: string | null) => {
    if (!sessionId) return;
    try {
      await api.updateSessionItem(sessionId, itemId, { separator_text: text ?? '' }, getPassword());
      await refreshSession();
    } catch { /* ignore */ }
  };

  const handleCreateTag = async () => {
    if (!sessionId || !newTagName.trim()) return;
    try {
      await api.createSessionFolder(sessionId, { name: newTagName.trim(), color: newTagColor }, getPassword());
      await refreshSession();
      setNewTagName('');
      setNewTagColor(TAG_COLORS[(folders.length + 1) % TAG_COLORS.length]);
      setCreatingTag(false);
    } catch { /* ignore */ }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    if (!sessionId || search) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    // Work with the filtered items (songs only, no separators)
    const songItems = displayItems.filter(e => e.type === 'song').map(e => (e as { type: 'song'; item: SessionItem }).item);
    const oldIndex = songItems.findIndex(i => i.id === active.id);
    const newIndex = songItems.findIndex(i => i.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    const reordered = arrayMove(songItems, oldIndex, newIndex);
    const itemIds = reordered.map(i => i.id);

    try {
      if (activeTagId !== null) {
        await api.reorderFolderItems(sessionId, activeTagId, itemIds, getPassword());
      } else {
        await api.reorderSessionItems(sessionId, itemIds, getPassword());
      }
      await refreshSession();
    } catch { /* ignore */ }
  };

  const getSongItems = () =>
    displayItems.filter(e => e.type === 'song').map(e => (e as { type: 'song'; item: SessionItem }).item);

  const handleMoveUp = async (itemId: number) => {
    if (!sessionId || search) return;
    const songItems = getSongItems();
    const idx = songItems.findIndex(i => i.id === itemId);
    if (idx <= 0) return;
    const reordered = arrayMove(songItems, idx, idx - 1);
    const itemIds = reordered.map(i => i.id);
    try {
      if (activeTagId !== null) {
        await api.reorderFolderItems(sessionId, activeTagId, itemIds, getPassword());
      } else {
        await api.reorderSessionItems(sessionId, itemIds, getPassword());
      }
      await refreshSession();
    } catch { /* ignore */ }
  };

  const handleMoveDown = async (itemId: number) => {
    if (!sessionId || search) return;
    const songItems = getSongItems();
    const idx = songItems.findIndex(i => i.id === itemId);
    if (idx < 0 || idx >= songItems.length - 1) return;
    const reordered = arrayMove(songItems, idx, idx + 1);
    const itemIds = reordered.map(i => i.id);
    try {
      if (activeTagId !== null) {
        await api.reorderFolderItems(sessionId, activeTagId, itemIds, getPassword());
      } else {
        await api.reorderSessionItems(sessionId, itemIds, getPassword());
      }
      await refreshSession();
    } catch { /* ignore */ }
  };

  const handleMoveToPosition = async (itemId: number, targetPos: number) => {
    if (!sessionId || search) return;
    const songItems = getSongItems();
    const idx = songItems.findIndex(i => i.id === itemId);
    if (idx < 0) return;
    const targetIndex = Math.max(0, Math.min(targetPos - 1, songItems.length - 1));
    if (targetIndex === idx) return;
    const reordered = arrayMove(songItems, idx, targetIndex);
    const itemIds = reordered.map(i => i.id);
    try {
      if (activeTagId !== null) {
        await api.reorderFolderItems(sessionId, activeTagId, itemIds, getPassword());
      } else {
        await api.reorderSessionItems(sessionId, itemIds, getPassword());
      }
      await refreshSession();
    } catch { /* ignore */ }
  };

  const handleRemoveItem = async (itemId: number) => {
    if (!sessionId) return;
    // If deleting the currently playing song, play the next one or stop
    if (itemId === currentItemId) {
      const nextItem = usePlayerStore.getState().getNextItem();
      if (nextItem) {
        usePlayerStore.getState().playItem(nextItem);
      } else {
        getPlaybackEngine().stop();
        usePlayerStore.setState({ currentItemId: null, currentSongId: null, isPlaying: false, currentTime: 0 });
      }
    }
    // Remove from queue if queued
    const queue = usePlayerStore.getState().queue;
    const queueIdx = queue.findIndex(q => q.item.id === itemId);
    if (queueIdx >= 0) {
      usePlayerStore.getState().removeFromQueue(queueIdx);
    }
    try {
      await api.removeSessionItem(sessionId, itemId, getPassword());
      await refreshSession();
    } catch { /* ignore */ }
  };

  const handleToggleDownload = (itemId: number) => {
    setSelectedForDownload(prev => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const handleSelectAllForDownload = () => {
    setSelectedForDownload(new Set(filteredItems.map(i => i.id)));
  };

  const handleDeselectAllForDownload = () => {
    setSelectedForDownload(new Set());
  };

  const handleDownloadSelected = async () => {
    const selectedIds = Array.from(selectedForDownload);
    if (selectedIds.length === 0) return;

    // Map item IDs to song IDs
    const songIds = selectedIds
      .map(itemId => filteredItems.find(i => i.id === itemId)?.song_id)
      .filter((id): id is number => id != null);

    if (songIds.length === 0) return;

    if (songIds.length === 1) {
      // Direct download
      const a = document.createElement('a');
      a.href = api.downloadUrl(songIds[0]);
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }

    // Multi download as ZIP
    setIsExporting(true);
    try {
      await api.exportSongs(songIds);
    } catch {
      /* ignore */
    } finally {
      setIsExporting(false);
    }
  };

  const playedCount = filteredItems.filter(i => playedSongIds.has(i.song_id)).length;

  // Build a song index lookup from filteredItems for display numbering
  const songIndexMap = useMemo(() => {
    const map = new Map<number, number>();
    filteredItems.forEach((item, idx) => map.set(item.id, idx));
    return map;
  }, [filteredItems]);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Tag chips */}
      <div className="px-4 py-2 border-b border-border overflow-x-auto flex-shrink-0">
        <div className="flex gap-1.5 flex-nowrap items-center">
          <button
            onClick={() => handleTagClick(null)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors min-h-[36px] ${
              activeTagId === null
                ? 'bg-accent text-white'
                : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover'
            }`}
          >
            Todas
          </button>
          {folders.map(folder => (
            <button
              key={folder.id}
              onClick={(e) => handleTagChipClick(folder.id, e)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors min-h-[36px] ${
                activeTagId === folder.id
                  ? 'text-white'
                  : 'text-text-secondary hover:opacity-80'
              }`}
              style={{
                backgroundColor: activeTagId === folder.id
                  ? folder.color
                  : `${folder.color}20`,
                borderColor: folder.color,
              }}
            >
              {folder.name}
            </button>
          ))}
          {/* Create tag button */}
          {!creatingTag && (
            <button
              onClick={() => {
                setNewTagColor(TAG_COLORS[folders.length % TAG_COLORS.length]);
                setCreatingTag(true);
              }}
              className="px-2 py-1.5 rounded-full text-xs text-text-muted hover:text-accent hover:bg-accent/10 transition-colors min-h-[36px] flex items-center gap-1 whitespace-nowrap"
              title="Nueva etiqueta"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
              </svg>
            </button>
          )}
        </div>
        {/* Inline tag creation */}
        {creatingTag && (
          <div className="flex items-center gap-2 mt-2">
            <input
              ref={tagInputRef}
              value={newTagName}
              onChange={e => setNewTagName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleCreateTag(); if (e.key === 'Escape') setCreatingTag(false); }}
              placeholder="Nombre..."
              className="flex-1 text-xs px-2 py-1.5 rounded-md bg-bg-primary border border-border/60 text-text-primary focus:outline-none focus:border-accent/60 placeholder:text-text-muted/50 min-w-0"
            />
            <div className="flex gap-1">
              {TAG_COLORS.map(c => (
                <button
                  key={c}
                  onClick={() => setNewTagColor(c)}
                  className="w-5 h-5 rounded-full transition-transform duration-100 flex-shrink-0"
                  style={{
                    backgroundColor: c,
                    boxShadow: newTagColor === c ? `0 0 0 2px ${c}40, 0 0 0 3px ${c}` : 'none',
                    transform: newTagColor === c ? 'scale(1.15)' : 'scale(1)',
                  }}
                />
              ))}
            </div>
            <button onClick={handleCreateTag} className="text-xs px-2 py-1 rounded bg-accent/20 text-accent hover:bg-accent/30 transition-colors whitespace-nowrap">
              Crear
            </button>
            <button onClick={() => setCreatingTag(false)} className="text-xs px-1.5 py-1 rounded text-text-muted hover:text-text-primary transition-colors">
              &times;
            </button>
          </div>
        )}
      </div>

      {/* "Playing from" banner when viewing a different tag */}
      {playbackTagId !== activeTagId && (isPlaying || currentItemId) && (() => {
        const playbackFolder = playbackTagId !== null
          ? folders.find(f => f.id === playbackTagId)
          : null;
        const tagName = playbackFolder?.name ?? 'Todas';
        return (
          <div
            className="px-4 py-2 border-b border-border flex-shrink-0 bg-accent/5 flex items-center gap-2 cursor-pointer hover:bg-accent/10 transition-colors"
            onClick={() => usePlayerStore.getState().setActiveTag(playbackTagId)}
          >
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-accent" />
            </span>
            <span className="text-xs text-accent font-medium">
              Sonando desde: {tagName}
            </span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-accent/60 ml-auto">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </div>
        );
      })()}

      {/* Playlist ended banner */}
      {playlistEnded && playlistEndedTagName && (
        <div className="px-4 py-2.5 border-b border-border flex-shrink-0 bg-amber-500/10 flex items-center gap-2">
          <span className="text-xs text-amber-400 font-medium flex-1">
            Termino: {playlistEndedTagName}
          </span>
          <button
            onClick={() => usePlayerStore.getState().replayTag()}
            className="text-xs px-2.5 py-1 rounded bg-accent/20 text-accent hover:bg-accent/30 transition-colors font-medium"
          >
            Repetir
          </button>
          <button
            onClick={() => usePlayerStore.getState().dismissPlaylistEnded()}
            className="text-xs px-2 py-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-tertiary transition-colors"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* Resume banner */}
      {resumeBanner && !currentItemId && (
        <div className="px-4 py-2.5 border-b border-border flex-shrink-0 bg-blue-500/10 flex items-center gap-2">
          <span className="text-xs text-blue-400 font-medium flex-1 truncate">
            Continuar: {resumeBanner.songTitle} a {formatTime(resumeBanner.time)}?
          </span>
          <button
            onClick={() => {
              if (!sessionId) return;
              const resume = getResumeState(sessionId);
              if (resume) {
                const item = usePlayerStore.getState().sessionItems.find(i => i.id === resume.currentItemId);
                if (item) {
                  usePlayerStore.setState({ playbackTagId: resume.playbackTagId });
                  usePlayerStore.getState().playItem(item);
                  setTimeout(() => {
                    usePlayerStore.getState().setCurrentTime(resume.currentTime);
                    getPlaybackEngine().seek(resume.currentTime);
                  }, 500);
                }
              }
              clearResumeState();
              setResumeBanner(null);
            }}
            className="text-xs px-2.5 py-1 rounded bg-blue-500/20 text-blue-400 hover:bg-blue-500/30 transition-colors font-medium whitespace-nowrap"
          >
            Continuar
          </button>
          <button
            onClick={() => { clearResumeState(); setResumeBanner(null); }}
            className="text-xs px-2 py-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-tertiary transition-colors"
          >
            No
          </button>
        </div>
      )}

      {/* Search bar */}
      <div className="px-4 py-2 border-b border-border flex-shrink-0">
        <div className="relative">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.3"/>
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
          </svg>
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar cancion..."
            className="w-full bg-bg-primary border border-border/60 rounded-md pl-8 pr-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-accent/60 placeholder:text-text-muted/50 transition-colors"
          />
        </div>
      </div>

      {/* Playlist time info */}
      <div className="px-4 py-1.5 border-b border-border flex items-center gap-3 text-xs text-text-muted font-mono flex-shrink-0 flex-wrap">
        <span title="Duración total">Total: {formatDuration(totalDuration)}</span>
        {currentItemId && (
          <span title="Tiempo restante">Restante: {formatDuration(totalRemaining)}</span>
        )}
        {accumulatedTime != null && (
          <span className="text-accent" title="Tiempo acumulado hasta la canción seleccionada">
            Acumulado: {formatDuration(accumulatedTime)}
          </span>
        )}
        {/* Offline cache button */}
        <div className="ml-auto relative" ref={offlineMenuRef}>
          <button
            onClick={() => setOfflineMenuOpen(!offlineMenuOpen)}
            className={`p-1.5 rounded transition-colors ${
              offlineFullyCached
                ? 'text-green-400 hover:text-green-300'
                : activeDownload
                  ? 'text-blue-400 animate-pulse'
                  : offlineCachedMeta
                    ? 'text-amber-400 hover:text-amber-300'
                    : 'text-text-muted hover:text-accent'
            }`}
            title={offlineFullyCached ? 'Sesion disponible offline' : offlineCachedMeta ? `${offlineCachedCount}/${offlineTotalSongs} canciones offline` : 'Descargar para offline'}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>
              {offlineFullyCached ? (
                <path d="M9 12l2 2 4-4" strokeWidth="2"/>
              ) : (
                <>
                  <line x1="12" y1="13" x2="12" y2="17"/>
                  <polyline points="9 15 12 18 15 15"/>
                </>
              )}
            </svg>
          </button>
          {offlineMenuOpen && sessionId && (
            <div className="absolute right-0 top-full mt-1 z-50 bg-bg-secondary/95 backdrop-blur-sm border border-border/60 rounded-lg shadow-xl py-1 min-w-[220px]">
              <button
                onClick={() => {
                  useOfflineStore.getState().downloadSession(sessionId);
                  setOfflineMenuOpen(false);
                }}
                disabled={!!activeDownload}
                className="w-full text-left px-3 py-2 text-xs text-text-primary hover:bg-bg-hover transition-colors flex items-center gap-2 disabled:opacity-40"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
                Descargar sesion completa
              </button>
              {activeTagId !== null && (() => {
                const folder = folders.find(f => f.id === activeTagId);
                return folder ? (
                  <button
                    onClick={() => {
                      useOfflineStore.getState().downloadSession(sessionId, activeTagId);
                      setOfflineMenuOpen(false);
                    }}
                    disabled={!!activeDownload}
                    className="w-full text-left px-3 py-2 text-xs text-text-primary hover:bg-bg-hover transition-colors flex items-center gap-2 disabled:opacity-40"
                  >
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: folder.color }} />
                    Descargar {folder.name}
                  </button>
                ) : null;
              })()}
              {cachedSessions[sessionId] && (
                <>
                  <div className="mx-2 my-0.5 border-t border-border/30" />
                  <div className="px-3 py-1.5 text-[10px] text-text-muted">
                    {cachedSessions[sessionId].cachedSongIds.length} canciones en cache
                    <span className="ml-1">({(cachedSessions[sessionId].cacheSize / 1024 / 1024).toFixed(0)} MB)</span>
                  </div>
                  <button
                    onClick={() => {
                      useOfflineStore.getState().clearSessionCache(sessionId);
                      setOfflineMenuOpen(false);
                    }}
                    className="w-full text-left px-3 py-2 text-xs text-red-400 hover:bg-bg-hover transition-colors flex items-center gap-2"
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                      <line x1="4" y1="4" x2="12" y2="12" />
                      <line x1="12" y1="4" x2="4" y2="12" />
                    </svg>
                    Limpiar cache
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* File download button */}
        <button
          onClick={() => { setDownloadMode(!downloadMode); if (downloadMode) setSelectedForDownload(new Set()); }}
          className={`p-1.5 rounded transition-colors ${
            downloadMode ? 'text-accent bg-accent/10' : 'text-text-muted hover:text-accent'
          }`}
          title={downloadMode ? 'Salir de modo descarga' : 'Descargar canciones'}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/>
            <line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
        </button>
      </div>

      {/* Queue */}
      <QueueSection />

      {/* Played status bar */}
      {playedCount > 0 && (
        <div className="px-4 py-2 flex items-center justify-between border-b border-border flex-shrink-0">
          <span className="text-xs text-text-muted">
            {playedCount}/{filteredItems.length} reproducidas
          </span>
          <button
            onClick={handleResetPlayed}
            className="text-xs text-accent hover:text-accent-hover transition-colors px-2 py-1 min-h-[32px]"
          >
            Reactivar canciones
          </button>
        </div>
      )}

      {/* Song list */}
      <div className="flex-1 overflow-y-auto" id="player-playlist-scroll">
        {displayItems.length === 0 ? (
          <div className="px-4 py-8 text-center text-text-muted text-sm">
            {search ? 'Sin resultados' : 'No hay canciones en esta vista'}
          </div>
        ) : (
          <DndContext collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
              <div className="py-1">
                {displayItems.map((entry) => {
                  if (entry.type === 'separator') {
                    return (
                      <div
                        key={`sep-${entry.id}`}
                        className="flex items-center gap-2 px-3 py-1.5"
                        style={{ background: 'linear-gradient(90deg, transparent, rgba(34,211,238,0.06) 20%, rgba(34,211,238,0.06) 80%, transparent)' }}
                      >
                        <div className="flex-1 flex items-center gap-3">
                          <div className="flex-1 h-px bg-gradient-to-r from-transparent via-cyan-400/40 to-transparent" />
                          <span className="text-xs font-bold text-cyan-400 uppercase tracking-wider whitespace-nowrap drop-shadow-[0_0_6px_rgba(34,211,238,0.5)]">
                            {entry.text}
                          </span>
                          <div className="flex-1 h-px bg-gradient-to-r from-transparent via-cyan-400/40 to-transparent" />
                        </div>
                      </div>
                    );
                  }
                  const item = entry.item;
                  const isPlayed = playedSongIds.has(item.song_id);
                  const isCurrent = item.id === currentItemId;
                  const isNext = nextUpItem?.id === item.id && !isCurrent;
                  const songIndex = songIndexMap.get(item.id) ?? 0;
                  return (
                    <SortableSongRow
                      key={item.id}
                      item={item}
                      isPlayed={isPlayed}
                      isCurrent={isCurrent}
                      isNext={isNext}
                      songIndex={songIndex}
                      folders={folders}
                      restrictedMode={restrictedMode}
                      totalItems={filteredItems.length}
                      isFirst={songIndex === 0}
                      isLast={songIndex === filteredItems.length - 1}
                      onPlay={handlePlayItem}
                      onAddToQueue={handleAddToQueue}
                      onSetSeparator={handleSetSeparator}
                      onMoveUp={handleMoveUp}
                      onMoveDown={handleMoveDown}
                      onMoveToPosition={handleMoveToPosition}
                      onRemove={handleRemoveItem}
                      isSelected={item.id === selectedItemId}
                      onSelect={setSelectedItemId}
                      downloadMode={downloadMode}
                      isCheckedForDownload={selectedForDownload.has(item.id)}
                      onToggleDownload={handleToggleDownload}
                      isCached={cachedSongIds.has(item.song_id)}
                    />
                  );
                })}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </div>

      {/* Download toolbar */}
      {downloadMode && (
        <div className="px-3 py-2 border-t border-border bg-bg-secondary flex-shrink-0 flex items-center gap-2 flex-wrap">
          <button
            onClick={handleSelectAllForDownload}
            className="text-xs px-2 py-1.5 rounded bg-bg-tertiary text-text-secondary hover:bg-bg-hover transition-colors whitespace-nowrap"
          >
            {activeTagId !== null
              ? `Seleccionar ${folders.find(f => f.id === activeTagId)?.name ?? 'etiqueta'}`
              : 'Seleccionar todo'}
          </button>
          <button
            onClick={handleDeselectAllForDownload}
            className="text-xs px-2 py-1.5 rounded bg-bg-tertiary text-text-secondary hover:bg-bg-hover transition-colors whitespace-nowrap"
          >
            Deseleccionar
          </button>
          <span className="text-xs text-text-muted tabular-nums">
            {selectedForDownload.size} seleccionada{selectedForDownload.size !== 1 ? 's' : ''}
          </span>
          <button
            onClick={handleDownloadSelected}
            disabled={selectedForDownload.size === 0 || isExporting}
            className="ml-auto text-xs px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40 disabled:cursor-default transition-colors font-medium flex items-center gap-1.5 whitespace-nowrap"
          >
            {isExporting ? (
              <>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" className="animate-spin">
                  <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeDasharray="31.4 31.4" strokeLinecap="round"/>
                </svg>
                Exportando...
              </>
            ) : (
              <>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
                Descargar{selectedForDownload.size > 1 ? ` (${selectedForDownload.size})` : ''}
              </>
            )}
          </button>
        </div>
      )}

      {/* Confirmation dialog for restricted mode */}
      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction?.title ?? ''}
        message={confirmAction?.message ?? ''}
        onConfirm={() => {
          confirmAction?.action();
          setConfirmAction(null);
        }}
        onCancel={() => setConfirmAction(null)}
      />

      {/* Toast notification */}
      {toastMessage && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 bg-green-600 text-white px-4 py-3 rounded-lg shadow-lg text-sm font-medium">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
