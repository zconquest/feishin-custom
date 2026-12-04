import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './lyrics.module.css';

import { queryKeys } from '/@/renderer/api/query-keys';
import { eventEmitter } from '/@/renderer/events/event-emitter';
import { PlayerLyricsFetchedEventPayload } from '/@/renderer/events/events';
import {
    AUTO_WORD_RETRY_MS,
    autoWordQueryKey,
    type AutoWordResult,
    blockAutoWordLyrics,
    hasAutoWordMetadata,
    loadAutoWordLyrics,
    resetAutoWordLyrics,
    updateAutoWordOffset,
} from '/@/renderer/features/lyrics/api/automatic-netease-word-lyrics';
import { translateLyrics } from '/@/renderer/features/lyrics/api/lyric-translate';
import {
    computeSelectedFromResult,
    getDisplayOffset,
    lyricsQueries,
    type LyricsQueryResult,
} from '/@/renderer/features/lyrics/api/lyrics-api';
import {
    formatStructuredLyricLabel,
    getLyricLineText,
    getLyricsLayers,
    getOverlayLayerKey,
    lyricsHasWordCues,
} from '/@/renderer/features/lyrics/api/lyrics-utils';
import { getNetEaseWordApi } from '/@/renderer/features/lyrics/api/netease-word-lyrics-api';
import { LocalWordLyrics } from '/@/renderer/features/lyrics/api/word-lyrics-api';
import { WORD_LYRICS_BACKGROUND_WARNING } from '/@/renderer/features/lyrics/api/word-lyrics-parser';
import { openLyricsExportModal } from '/@/renderer/features/lyrics/components/lyrics-export-form';
import { openWordLyricsModal } from '/@/renderer/features/lyrics/components/word-lyrics-modal';
import {
    useFuriganaLyrics,
    useRomajiLyrics,
    useSyncedRomajiLyrics,
} from '/@/renderer/features/lyrics/hooks/use-furigana-lyrics';
import { LyricsActions } from '/@/renderer/features/lyrics/lyrics-actions';
import { SynchronizedKaraokeLyrics } from '/@/renderer/features/lyrics/synchronized-karaoke-lyrics';
import {
    SynchronizedLyrics,
    SynchronizedLyricsProps,
} from '/@/renderer/features/lyrics/synchronized-lyrics';
import {
    UnsynchronizedLyrics,
    UnsynchronizedLyricsProps,
} from '/@/renderer/features/lyrics/unsynchronized-lyrics';
import { openLyricsSettingsModal } from '/@/renderer/features/lyrics/utils/open-lyrics-settings-modal';
import { VisualLyrics } from '/@/renderer/features/lyrics/visual-lyrics';
import { usePlayerEvents } from '/@/renderer/features/player/audio-player/hooks/use-player-events';
import { useIsRadioActive } from '/@/renderer/features/radio/hooks/use-radio-player';
import { ComponentErrorBoundary } from '/@/renderer/features/shared/components/component-error-boundary';
import { queryClient } from '/@/renderer/lib/react-query';
import { useLyricsSettings, usePlayerSong } from '/@/renderer/store';
import { logger } from '/@/renderer/utils/logger';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Button } from '/@/shared/components/button/button';
import { Center } from '/@/shared/components/center/center';
import { Group } from '/@/shared/components/group/group';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { Text } from '/@/shared/components/text/text';
import { toast } from '/@/shared/components/toast/toast';
import { useLocalStorage } from '/@/shared/hooks/use-local-storage';
import { LyricsOverride } from '/@/shared/types/domain-types';

type LyricsProps = {
    fadeOutNoLyricsMessage?: boolean;
    presentation?: 'standard' | 'visual';
    settingsKey?: string;
};

export const Lyrics = ({
    fadeOutNoLyricsMessage = true,
    presentation = 'standard',
    settingsKey = 'default',
}: LyricsProps) => {
    const currentSong = usePlayerSong();
    const isRadioActive = useIsRadioActive();

    const isLyricsDisabled = isRadioActive;

    const {
        delayMs,
        enableAutoTranslation,
        enableFurigana,
        enableRomaji,
        fetch: fetchLyrics,
        preferLocalLyrics,
        translationApiKey,
        translationApiProvider,
        translationTargetLanguage,
    } = useLyricsSettings();
    const { t } = useTranslation();
    const [index, setIndexState] = useState(0);
    const [translatedLyrics, setTranslatedLyrics] = useState<null | string>(null);
    const [showTranslation, setShowTranslation] = useState(false);
    const [visibleOverlayLayerKeys, setVisibleOverlayLayerKeys] = useLocalStorage<string[]>({
        defaultValue: [],
        key: `lyrics:visible-overlay-layers:${settingsKey}`,
    });
    const [pendingSongId, setPendingSongId] = useState<string | undefined>(currentSong?.id);
    const lyricsFetchTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const previousSongIdRef = useRef<string | undefined>(currentSong?.id);

    useEffect(() => {
        const currentSongId = currentSong?.id;
        const previousSongId = previousSongIdRef.current;

        if (currentSongId === previousSongId) {
            return;
        }

        previousSongIdRef.current = currentSongId;
        setPendingSongId(undefined);

        if (!currentSongId) {
            return;
        }

        clearTimeout(lyricsFetchTimeoutRef.current);
        lyricsFetchTimeoutRef.current = setTimeout(() => {
            setPendingSongId(currentSongId);
        }, 500);

        return () => {
            clearTimeout(lyricsFetchTimeoutRef.current);
        };
    }, [currentSong?.id]);

    const lyricsKey = useMemo(() => {
        if (!currentSong?._serverId || !currentSong?.id) return null;
        return queryKeys.songs.lyrics(currentSong._serverId, { songId: currentSong.id });
    }, [currentSong]);

    const shouldFetchLyrics = !isLyricsDisabled && !!currentSong?._serverId && !!currentSong?.id;
    const isWaitingToFetchLyrics = shouldFetchLyrics && pendingSongId !== currentSong?.id;

    const { data, isLoading, isRefetching } = useQuery(
        lyricsQueries.songLyrics(
            {
                options: {
                    enabled:
                        !!pendingSongId && pendingSongId === currentSong?.id && !isLyricsDisabled,
                },
                query: { songId: currentSong?.id || '' },
                serverId: currentSong?._serverId || '',
            },
            currentSong,
        ),
    );

    useEffect(() => {
        const handlePlayerLyricsFetched = (payload: PlayerLyricsFetchedEventPayload) => {
            eventEmitter.emit('PLAYER_LYRICS_FETCHED', payload);
        };

        if (data && data.selected) {
            handlePlayerLyricsFetched({
                lyrics: data.selected,
                offsetMs: data.selectedOffsetMs,
                synced: data.selectedSynced,
            });
        }

        return () => {
            eventEmitter.off('PLAYER_LYRICS_FETCHED', handlePlayerLyricsFetched);
        };
    }, [data]);

    const indexToUse = data?.selectedStructuredIndex ?? index;
    useEffect(() => {
        if (data != null) setIndexState(data.selectedStructuredIndex);
    }, [data]);

    const baseSelection = useMemo(() => {
        if (!data) return { selected: null, selectedSynced: false };
        return computeSelectedFromResult(data, preferLocalLyrics, indexToUse);
    }, [data, indexToUse, preferLocalLyrics]);
    const neteaseApi = getNetEaseWordApi();
    const allowAutomaticWords =
        presentation === 'visual' &&
        !!neteaseApi &&
        !!fetchLyrics &&
        !isLyricsDisabled &&
        !!currentSong &&
        hasAutoWordMetadata(currentSong) &&
        pendingSongId === currentSong.id &&
        !!data &&
        !isLoading &&
        !isRefetching &&
        !data.wordTiming &&
        !data.overrideSelection &&
        !data.suppressRemoteAuto &&
        !(
            Array.isArray(baseSelection.selected?.lyrics) &&
            lyricsHasWordCues(baseSelection.selected.lyrics)
        );
    const automaticWords = useQuery({
        enabled: allowAutomaticWords && !!neteaseApi,
        queryFn: ({ signal }) => loadAutoWordLyrics(currentSong!, neteaseApi!, signal),
        queryKey: autoWordQueryKey(currentSong),
        refetchOnWindowFocus: false,
        retry: false,
        staleTime: AUTO_WORD_RETRY_MS,
    });
    const automaticRecord = allowAutomaticWords ? automaticWords.data?.record : null;
    const activeWordTiming = data?.wordTiming ?? automaticRecord;
    const { selected: lyrics, selectedSynced: synced } = useMemo(() => {
        if (!data || !automaticRecord) return baseSelection;
        return computeSelectedFromResult(
            {
                ...data,
                wordTiming: automaticRecord,
                wordTimingOffsetMs: automaticWords.data?.offsetMs ?? 0,
            },
            preferLocalLyrics,
            indexToUse,
        );
    }, [
        automaticRecord,
        automaticWords.data?.offsetMs,
        baseSelection,
        data,
        indexToUse,
        preferLocalLyrics,
    ]);
    const retryAutomaticWords = async () => {
        if (!currentSong) return;
        try {
            const queryKey = autoWordQueryKey(currentSong);
            await queryClient.cancelQueries({ exact: true, queryKey });
            await resetAutoWordLyrics(currentSong);
            queryClient.setQueryData(queryKey, undefined);
            await automaticWords.refetch();
        } catch (error) {
            logger.warn('Could not retry automatic word lyrics', { error });
            toast.error({ message: t('wordTiming.autoStorageFailed') });
        }
    };

    const { data: furiganaConvertedLyrics } = useFuriganaLyrics(lyrics?.lyrics, !!enableFurigana);
    const { data: romajiConvertedLyrics, isFetching: isFetchingRomaji } = useRomajiLyrics(
        lyrics?.lyrics,
        !!enableRomaji,
    );

    const rawSyncedLyrics = useMemo(() => {
        if (!synced || !lyrics || !('lyrics' in lyrics) || !Array.isArray(lyrics.lyrics)) {
            return null;
        }

        return lyrics.lyrics;
    }, [lyrics, synced]);

    const displayLyrics = useMemo(() => {
        if (isLyricsDisabled || !lyrics) return null;
        if (enableFurigana && furiganaConvertedLyrics) {
            return { ...lyrics, lyrics: furiganaConvertedLyrics };
        }
        return lyrics;
    }, [enableFurigana, isLyricsDisabled, lyrics, furiganaConvertedLyrics]);

    const currentOffsetMs = useMemo(() => {
        if (!data) return 0;
        return getDisplayOffset(lyrics, data.selectedOffsetMs, indexToUse, data.local, delayMs);
    }, [data, delayMs, indexToUse, lyrics]);

    const layers = useMemo(() => {
        if (!Array.isArray(data?.local)) {
            return null;
        }

        return getLyricsLayers(data.local);
    }, [data]);

    const overlayLayerToggles = useMemo(() => {
        if (!layers?.overlayLayers.length) {
            return [];
        }

        return layers.overlayLayers.map((layer) => ({
            key: getOverlayLayerKey(layer),
            kind: layer.synced ? (layer.kind ?? 'main') : 'main',
            label: formatStructuredLyricLabel(layer),
        }));
    }, [layers]);

    const visibleOverlayKeys = useMemo(
        () => new Set(visibleOverlayLayerKeys),
        [visibleOverlayLayerKeys],
    );

    const visibleOverlayLayers = useMemo(() => {
        if (!layers?.overlayLayers.length || !visibleOverlayKeys.size) {
            return [];
        }

        return layers.overlayLayers.filter((layer) =>
            visibleOverlayKeys.has(getOverlayLayerKey(layer)),
        );
    }, [layers, visibleOverlayKeys]);

    const pronunciationLyricsOverlay = useMemo(() => {
        const layer = visibleOverlayLayers.find(
            (entry) => entry.synced && entry.kind === 'pronunciation',
        );

        return layer?.synced ? layer.lyrics : null;
    }, [visibleOverlayLayers]);

    const translationLyricsOverlay = useMemo(() => {
        const layer = visibleOverlayLayers.find(
            (entry) => entry.synced && entry.kind === 'translation',
        );

        return layer?.synced ? layer.lyrics : null;
    }, [visibleOverlayLayers]);

    const extraOverlayLyrics = useMemo(() => {
        return visibleOverlayLayers
            .filter(
                (entry) =>
                    entry.synced && entry.kind !== 'pronunciation' && entry.kind !== 'translation',
            )
            .map((entry) => (entry.synced ? entry.lyrics : null))
            .filter((entry): entry is NonNullable<typeof entry> => entry != null);
    }, [visibleOverlayLayers]);

    const selectedAgents = useMemo(() => {
        if (!lyrics || !('synced' in lyrics) || !lyrics.synced) {
            return undefined;
        }

        return lyrics.agents;
    }, [lyrics]);

    const displayOffsetMs = isLyricsDisabled ? 0 : currentOffsetMs;
    const useServerPronunciation = !!pronunciationLyricsOverlay;

    const shouldGenerateSyncedRomaji =
        !!enableRomaji &&
        !!rawSyncedLyrics &&
        lyricsHasWordCues(rawSyncedLyrics) &&
        !useServerPronunciation;

    const { data: syncedRomajiLyrics, isFetching: isFetchingSyncedRomaji } = useSyncedRomajiLyrics(
        rawSyncedLyrics,
        shouldGenerateSyncedRomaji,
    );

    const isKaraoke = useMemo(() => {
        if (!synced || !displayLyrics || !('lyrics' in displayLyrics)) {
            return false;
        }

        return Array.isArray(displayLyrics.lyrics) && lyricsHasWordCues(displayLyrics.lyrics);
    }, [displayLyrics, synced]);

    const syncedLyricsProps = useMemo(() => {
        if (!displayLyrics) {
            return null;
        }

        return {
            ...(displayLyrics as SynchronizedLyricsProps),
            extraOverlayLyrics: isKaraoke ? extraOverlayLyrics : undefined,
            offsetMs: displayOffsetMs,
            pronunciationLyrics: pronunciationLyricsOverlay,
            romajiLyrics:
                enableRomaji && !useServerPronunciation && !shouldGenerateSyncedRomaji
                    ? (romajiConvertedLyrics as SynchronizedLyricsProps['romajiLyrics'])
                    : null,
            settingsKey,
            syncedRomajiLyrics: shouldGenerateSyncedRomaji ? (syncedRomajiLyrics ?? null) : null,
            translatedLyrics:
                showTranslation && !translationLyricsOverlay ? translatedLyrics : null,
            translationLyrics: translationLyricsOverlay,
        };
    }, [
        displayLyrics,
        displayOffsetMs,
        enableRomaji,
        extraOverlayLyrics,
        isKaraoke,
        pronunciationLyricsOverlay,
        romajiConvertedLyrics,
        shouldGenerateSyncedRomaji,
        syncedRomajiLyrics,
        settingsKey,
        showTranslation,
        translatedLyrics,
        translationLyricsOverlay,
        useServerPronunciation,
    ]);

    const handleOnSearchOverride = useCallback(
        (params: LyricsOverride) => {
            if (!lyricsKey) return;
            queryClient.setQueryData<LyricsQueryResult>(lyricsKey, (prev) =>
                prev ? { ...prev, overrideSelection: params } : prev,
            );
            queryClient.invalidateQueries({ queryKey: lyricsKey });
        },
        [lyricsKey],
    );

    const handleUpdateOffset = useCallback(
        (offsetMs: number) => {
            if (!currentSong || !lyricsKey) return;

            if (automaticRecord) {
                void updateAutoWordOffset(currentSong, offsetMs)
                    .then(() => {
                        queryClient.setQueryData<AutoWordResult>(
                            autoWordQueryKey(currentSong),
                            (previous) =>
                                previous?.status === 'success'
                                    ? { ...previous, offsetMs }
                                    : previous,
                        );
                    })
                    .catch((error) => {
                        logger.warn('Could not save automatic word lyric offset', { error });
                        toast.error({ message: t('wordTiming.autoStorageFailed') });
                    });
                return;
            }
            queryClient.setQueryData<LyricsQueryResult>(lyricsKey, (prev) => {
                if (!prev) return prev;
                if (prev.wordTiming) return { ...prev, wordTimingOffsetMs: offsetMs };
                const updated = { ...prev, selectedOffsetMs: offsetMs };
                if (Array.isArray(prev.local) && prev.local.length > 0) {
                    const idx = Math.min(indexToUse, prev.local.length - 1);
                    updated.local = [...prev.local];
                    updated.local[idx] = {
                        ...updated.local[idx],
                        offsetMs,
                    };
                }
                return updated;
            });
        },
        [automaticRecord, currentSong, indexToUse, lyricsKey, t],
    );

    const setIndex = useCallback(
        (newIndex: number) => {
            setIndexState(newIndex);
            if (!lyricsKey || !data) return;
            const { selected: nextSelected, selectedSynced: nextSynced } =
                computeSelectedFromResult(data, preferLocalLyrics, newIndex);
            const nextOffset = getDisplayOffset(
                nextSelected,
                data.selectedOffsetMs,
                newIndex,
                data.local,
                delayMs,
            );
            queryClient.setQueryData<LyricsQueryResult>(lyricsKey, (prev) =>
                prev
                    ? {
                          ...prev,
                          selected: nextSelected,
                          selectedOffsetMs: prev.wordTiming ? prev.selectedOffsetMs : nextOffset,
                          selectedStructuredIndex: newIndex,
                          selectedSynced: nextSynced,
                      }
                    : prev,
            );
        },
        [data, delayMs, lyricsKey, preferLocalLyrics],
    );

    const handleOnRemoveLyric = useCallback(async () => {
        if (!currentSong || !lyricsKey) return;
        try {
            await blockAutoWordLyrics(currentSong);
            queryClient.setQueryData<AutoWordResult>(autoWordQueryKey(currentSong), (previous) =>
                previous ? { ...previous, record: null, status: 'blocked' } : previous,
            );
        } catch (error) {
            logger.warn('Could not suppress automatic word lyrics', { error });
            toast.error({ message: t('wordTiming.autoStorageFailed') });
            return;
        }

        queryClient.setQueryData<LyricsQueryResult>(lyricsKey, (prev) =>
            prev
                ? {
                      ...prev,
                      overrideData: null,
                      overrideSelection: null,
                      remoteAuto: null,
                      suppressRemoteAuto: true,
                  }
                : prev,
        );
        await queryClient.invalidateQueries({ queryKey: lyricsKey });
    }, [currentSong, lyricsKey, t]);

    const fetchTranslation = useCallback(async () => {
        if (!lyrics || isLyricsDisabled) return;
        const originalLyrics = Array.isArray(lyrics.lyrics)
            ? lyrics.lyrics.map((line) => getLyricLineText(line)).join('\n')
            : lyrics.lyrics;
        const TranslatedText: null | string = await translateLyrics(
            originalLyrics,
            translationApiKey,
            translationApiProvider,
            translationTargetLanguage,
        );
        setTranslatedLyrics(TranslatedText);
        setShowTranslation(true);
    }, [
        isLyricsDisabled,
        lyrics,
        translationApiKey,
        translationApiProvider,
        translationTargetLanguage,
    ]);

    const handleOnTranslateLyric = useCallback(async () => {
        if (translatedLyrics) {
            setShowTranslation(!showTranslation);
            return;
        }
        await fetchTranslation();
    }, [translatedLyrics, showTranslation, fetchTranslation]);

    const handleToggleOverlayLayer = useCallback(
        (key: string) => {
            setVisibleOverlayLayerKeys((current) => {
                const next = new Set(current);
                if (next.has(key)) {
                    next.delete(key);
                } else {
                    next.add(key);
                }
                return Array.from(next);
            });
        },
        [setVisibleOverlayLayerKeys],
    );

    usePlayerEvents(
        {
            onCurrentSongChange: () => {
                setIndexState(0);
                setShowTranslation(false);
                setTranslatedLyrics(null);
            },
        },
        [],
    );

    useEffect(() => {
        if (displayLyrics && !translatedLyrics && enableAutoTranslation) {
            fetchTranslation();
        }
    }, [displayLyrics, translatedLyrics, enableAutoTranslation, fetchTranslation]);

    const languages = useMemo(() => {
        const local = data?.local;
        if (Array.isArray(local)) {
            return local.map((lyric, idx) => ({
                label: formatStructuredLyricLabel(lyric),
                value: idx.toString(),
            }));
        }
        if (local && !Array.isArray(local) && 'lyrics' in local) {
            return [{ label: 'xxx', value: '0' }];
        }
        return [];
    }, [data?.local]);

    const isWaitingForRomaji =
        !!enableRomaji &&
        !!lyrics &&
        (isFetchingRomaji || (shouldGenerateSyncedRomaji && isFetchingSyncedRomaji));

    const isLoadingLyrics =
        shouldFetchLyrics &&
        (isWaitingToFetchLyrics || isLoading || isRefetching || isWaitingForRomaji);
    const hasNoLyrics = !displayLyrics;
    const [shouldFadeOut, setShouldFadeOut] = useState(false);

    useEffect(() => {
        if (!fadeOutNoLyricsMessage) {
            setShouldFadeOut(false);
            return undefined;
        }

        if (!isLoadingLyrics && hasNoLyrics) {
            const timer = setTimeout(() => {
                setShouldFadeOut(true);
            }, 3000);
            return () => clearTimeout(timer);
        }

        if (!hasNoLyrics) {
            setShouldFadeOut(false);
        }

        return undefined;
    }, [isLoadingLyrics, hasNoLyrics, fadeOutNoLyricsMessage]);

    const handleExportLyrics = useCallback(() => {
        if (lyrics && !isLyricsDisabled) {
            openLyricsExportModal({ lyrics, offsetMs: currentOffsetMs, synced });
        }
    }, [currentOffsetMs, isLyricsDisabled, lyrics, synced]);

    const handleWordTimingChange = (record: LocalWordLyrics | null) => {
        if (!lyricsKey) return;
        if (!record && currentSong) {
            queryClient.setQueryData<AutoWordResult>(autoWordQueryKey(currentSong), (previous) =>
                previous ? { ...previous, record: null, status: 'blocked' } : previous,
            );
        }
        queryClient.setQueryData<LyricsQueryResult>(lyricsKey, (previous) =>
            previous ? { ...previous, wordTiming: record, wordTimingOffsetMs: 0 } : previous,
        );
        void queryClient.invalidateQueries({ queryKey: lyricsKey });
    };

    const handleOpenSettings = () => {
        openLyricsSettingsModal(settingsKey);
    };

    return (
        <ComponentErrorBoundary>
            <div
                className={clsx(styles.lyricsContainer, {
                    [styles.visualPresentation]: presentation === 'visual',
                })}
            >
                <ActionIcon
                    className={styles.settingsIcon}
                    icon="settings2"
                    iconProps={{ size: 'lg' }}
                    onClick={handleOpenSettings}
                    pos="absolute"
                    right={0}
                    top={0}
                    variant="subtle"
                />
                {isLoadingLyrics ? (
                    <Spinner container />
                ) : (
                    <AnimatePresence mode="sync">
                        {hasNoLyrics ? (
                            <Center flex={1} w="100%">
                                <motion.div
                                    animate={{ opacity: shouldFadeOut ? 0 : 1 }}
                                    initial={{ opacity: 1 }}
                                    transition={{ duration: 0.5 }}
                                >
                                    <Group>
                                        <Text fw={500} isMuted isNoSelect>
                                            {t('page.fullscreenPlayer.noLyrics')}
                                        </Text>
                                    </Group>
                                </motion.div>
                            </Center>
                        ) : (
                            <motion.div
                                animate={{ opacity: 1 }}
                                className={clsx(styles.scrollContainer, {
                                    [styles.visualContainer]: presentation === 'visual',
                                })}
                                initial={{ opacity: 0 }}
                                transition={{ duration: 0.5 }}
                            >
                                {synced && syncedLyricsProps ? (
                                    presentation === 'visual' ? (
                                        <VisualLyrics
                                            lyrics={rawSyncedLyrics ?? syncedLyricsProps.lyrics}
                                            offsetMs={displayOffsetMs}
                                            settingsKey={settingsKey}
                                            timingLabel={
                                                automaticRecord
                                                    ? t('wordTiming.autoAttribution')
                                                    : activeWordTiming
                                                      ? `${t(`wordTiming.sources.${activeWordTiming.source}`)} | ${activeWordTiming.source === 'generated' ? t('wordTiming.estimatedQuality', { quality: activeWordTiming.quality }) : t('wordTiming.sourceQuality')}${activeWordTiming.warnings.includes(WORD_LYRICS_BACKGROUND_WARNING) ? ` | ${t('wordTiming.backgroundOmitted')}` : ''}`
                                                      : undefined
                                            }
                                        />
                                    ) : isKaraoke ? (
                                        <SynchronizedKaraokeLyrics
                                            {...syncedLyricsProps}
                                            agents={selectedAgents}
                                        />
                                    ) : (
                                        <SynchronizedLyrics {...syncedLyricsProps} />
                                    )
                                ) : (
                                    <>
                                        {presentation === 'visual' && (
                                            <Text
                                                className={styles.fallbackLabel}
                                                isMuted
                                                size="xs"
                                                ta="center"
                                            >
                                                {t('page.fullscreenPlayer.visualUnsynced')}
                                            </Text>
                                        )}
                                        <UnsynchronizedLyrics
                                            {...(displayLyrics as UnsynchronizedLyricsProps)}
                                            romajiLyrics={
                                                enableRomaji
                                                    ? (romajiConvertedLyrics as UnsynchronizedLyricsProps['romajiLyrics'])
                                                    : null
                                            }
                                            settingsKey={settingsKey}
                                            translatedLyrics={
                                                showTranslation ? translatedLyrics : null
                                            }
                                        />
                                    </>
                                )}
                            </motion.div>
                        )}
                    </AnimatePresence>
                )}
                <div
                    className={styles.actionsContainer}
                    data-visual-controls={presentation === 'visual' || undefined}
                >
                    {presentation === 'visual' && currentSong && (
                        <div className={styles.wordTimingTools}>
                            {allowAutomaticWords && (
                                <>
                                    <Text
                                        aria-live="polite"
                                        data-auto-word-lyrics-status={
                                            automaticWords.isFetching
                                                ? 'searching'
                                                : automaticWords.isError
                                                  ? 'error'
                                                  : (automaticWords.data?.status ?? 'searching')
                                        }
                                        isMuted
                                        size="xs"
                                    >
                                        {t(
                                            `wordTiming.autoStatus.${automaticWords.isFetching ? 'searching' : automaticWords.isError ? 'error' : (automaticWords.data?.status ?? 'searching')}`,
                                        )}
                                    </Text>
                                    {!automaticWords.isFetching && !automaticRecord && (
                                        <Button
                                            onClick={retryAutomaticWords}
                                            size="compact-sm"
                                            variant="subtle"
                                        >
                                            {t('wordTiming.autoRetry')}
                                        </Button>
                                    )}
                                </>
                            )}
                            <Button
                                onClick={() =>
                                    openWordLyricsModal({
                                        currentRecord: activeWordTiming,
                                        lines: rawSyncedLyrics,
                                        onChange: handleWordTimingChange,
                                        song: currentSong,
                                    })
                                }
                                size="compact-sm"
                                variant="subtle"
                            >
                                {t('wordTiming.title')}
                            </Button>
                        </div>
                    )}
                    <LyricsActions
                        hasLyrics={!!displayLyrics}
                        index={indexToUse}
                        languages={languages}
                        offsetMs={displayOffsetMs}
                        onExportLyrics={handleExportLyrics}
                        onRemoveLyric={handleOnRemoveLyric}
                        onSearchOverride={handleOnSearchOverride}
                        onToggleOverlayLayer={handleToggleOverlayLayer}
                        onTranslateLyric={
                            translationApiProvider && translationApiKey
                                ? handleOnTranslateLyric
                                : undefined
                        }
                        onUpdateOffset={handleUpdateOffset}
                        overlayLayers={overlayLayerToggles}
                        setIndex={setIndex}
                        settingsKey={settingsKey}
                        visibleOverlayKeys={visibleOverlayKeys}
                    />
                </div>
            </div>
        </ComponentErrorBoundary>
    );
};
