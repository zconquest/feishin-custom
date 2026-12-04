import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';

import styles from '../components/discovery.module.css';

import { queryKeys } from '/@/renderer/api/query-keys';
import { discoveryQueries } from '/@/renderer/features/discovery/api/discovery-api';
import { fetchDiscoveryLibrary } from '/@/renderer/features/discovery/api/discovery-library';
import {
    CacheNotice,
    Cover,
    DiscoveryError,
    DiscoveryShell,
} from '/@/renderer/features/discovery/components/discovery-shared';
import { WishlistButton } from '/@/renderer/features/discovery/components/wishlist-button';
import { matchReleaseAvailability } from '/@/renderer/features/discovery/utils/availability';
import { usePlayer } from '/@/renderer/features/player/context/player-context';
import { useCurrentServerId } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { Checkbox } from '/@/shared/components/checkbox/checkbox';
import { Group } from '/@/shared/components/group/group';
import { Select } from '/@/shared/components/select/select';
import { Stack } from '/@/shared/components/stack/stack';
import { Text } from '/@/shared/components/text/text';
import { DiscoveryRelease } from '/@/shared/types/discovery';
import { Play } from '/@/shared/types/types';

const ReleaseContent = ({ release }: { release: DiscoveryRelease }) => {
    const { t } = useTranslation();
    const serverId = useCurrentServerId();
    const player = usePlayer();
    const [localArtistId, setLocalArtistId] = useState<string>();
    const artist = useQuery(discoveryQueries.artist(release.artistIds[0] ?? ''));
    const library = useQuery({
        enabled: Boolean(artist.data),
        queryFn: ({ signal }) =>
            fetchDiscoveryLibrary({ artist: artist.data!.data, localArtistId, serverId, signal }),
        queryKey: queryKeys.discovery.library(serverId, release.artistIds.join(','), localArtistId),
        staleTime: 60000,
    });
    const availability =
        library.data && !library.data.ambiguous
            ? matchReleaseAvailability(release, library.data.albums)
            : undefined;
    const year = Number(release.date.slice(0, 4));
    const request = {
        artist: release.artist,
        groupId: release.groupId,
        releaseId: release.id,
        title: release.title,
        ...(Number.isInteger(year) && year > 0 ? { year } : {}),
    };
    return (
        <>
            <div className={styles.header}>
                <Cover id={release.id} key={release.id} release title={release.title} />
                <Stack>
                    <h1>{release.title}</h1>
                    <Group>
                        {release.artistIds.map((id, index) => (
                            <Link key={id} to={`/explore/artist/${id}`}>
                                {artist.data?.data.id === id
                                    ? artist.data.data.name
                                    : `${release.artist}${release.artistIds.length > 1 ? ` (${index + 1})` : ''}`}
                            </Link>
                        ))}
                    </Group>
                    <Text>
                        {release.date} · {release.status}
                    </Text>
                    <Text role="status">
                        {availability
                            ? t(`discovery.${availability.state}`)
                            : t(
                                  artist.error || library.error || library.data?.ambiguous
                                      ? 'discovery.unknown'
                                      : 'discovery.checking',
                              )}
                    </Text>
                    {availability && (
                        <Text size="sm">
                            {t('discovery.trackCounts', {
                                present: availability.matchedCount,
                                total: availability.totalCount,
                            })}{' '}
                            {availability.explanation}
                        </Text>
                    )}
                    {availability?.localAlbumId && (
                        <Link to={`/library/albums/${availability.localAlbumId}`}>
                            {t('discovery.openLocal')}
                        </Link>
                    )}
                    {availability?.state !== 'downloaded' && (
                        <WishlistButton key={release.groupId} request={request} />
                    )}
                </Stack>
            </div>
            {artist.error && (
                <DiscoveryError error={artist.error} retry={() => void artist.refetch()} />
            )}
            {library.error && (
                <DiscoveryError error={library.error} retry={() => void library.refetch()} />
            )}
            {library.data?.ambiguous && (
                <Stack>
                    <Text>{library.data.explanation}</Text>
                    <Select
                        data={library.data.artists.map((item) => ({
                            label: `${item.name} (${item.mbz || item.id})`,
                            value: item.id,
                        }))}
                        label={t('discovery.localArtist')}
                        onChange={(value) => setLocalArtistId(value ?? undefined)}
                        value={localArtistId ?? null}
                    />
                </Stack>
            )}
            {!release.complete && <Text role="alert">{t('discovery.incomplete')}</Text>}
            <h2>{t('discovery.tracks')}</h2>
            <table className={styles.tracks}>
                <thead>
                    <tr>
                        <th scope="col">#</th>
                        <th scope="col">{t('discovery.trackTitle')}</th>
                        <th scope="col">{t('discovery.availability')}</th>
                        <th scope="col">{t('discovery.playback')}</th>
                    </tr>
                </thead>
                <tbody>
                    {release.tracks.map((track) => {
                        const match = availability?.tracks.find(
                            (item) => item.track.id === track.id,
                        );
                        return (
                            <tr key={`${track.disc}:${track.position}:${track.id}`}>
                                <td>
                                    {track.disc}.{track.number}
                                </td>
                                <td>
                                    {track.title}
                                    <Text size="xs" variant="secondary">
                                        {track.artist}
                                    </Text>
                                </td>
                                <td>
                                    {t(
                                        `discovery.${availability ? (match?.song ? 'downloaded' : 'missing') : 'unknown'}`,
                                    )}
                                </td>
                                <td>
                                    {match?.song && (
                                        <Button
                                            onClick={() =>
                                                player.addToQueueByData([match.song!], Play.NOW)
                                            }
                                            size="xs"
                                        >
                                            {t('discovery.play')}
                                        </Button>
                                    )}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
            {release.tracks.length === 0 && <Text>{t('discovery.noTracks')}</Text>}
        </>
    );
};

const AlbumContent = ({ groupId }: { groupId: string }) => {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const [unofficial, setUnofficial] = useState(false);
    const editions = useQuery(discoveryQueries.editions(groupId, unofficial));
    const selectedId = params.get('releaseId') || editions.data?.data[0]?.id || '';
    const release = useQuery(discoveryQueries.release(selectedId));
    const selected = release.data?.data;
    const validRelease = selected?.groupId === groupId;
    return (
        <>
            <h2>{t('discovery.edition')}</h2>
            <Text>{t('discovery.editionNotice')}</Text>
            <div className={styles.filters}>
                <Select
                    data={
                        editions.data?.data.map((item) => ({
                            label: [
                                item.title,
                                item.date,
                                item.country,
                                item.status,
                                item.disambiguation,
                                `${item.trackCount} ${t('discovery.tracks')}`,
                            ]
                                .filter(Boolean)
                                .join(' · '),
                            value: item.id,
                        })) ?? []
                    }
                    label={t('discovery.edition')}
                    onChange={(value) => {
                        if (value) setParams({ releaseId: value });
                    }}
                    searchable
                    value={selectedId || null}
                    width="100%"
                />
                <Checkbox
                    checked={unofficial}
                    label={t('discovery.unofficial')}
                    onChange={(event) => setUnofficial(event.currentTarget.checked)}
                />
            </div>
            {editions.isPending && <Text>{t('discovery.loading')}</Text>}
            {editions.error && (
                <DiscoveryError error={editions.error} retry={() => void editions.refetch()} />
            )}
            <CacheNotice result={editions.data} />
            {editions.data?.data.length === 0 && <Text>{t('discovery.noEditions')}</Text>}
            {selectedId && release.isPending && <Text>{t('discovery.loading')}</Text>}
            {release.error && (
                <DiscoveryError error={release.error} retry={() => void release.refetch()} />
            )}
            <CacheNotice result={release.data} />
            {selected && !validRelease && <Text role="alert">{t('discovery.wrongEdition')}</Text>}
            {validRelease && selected && <ReleaseContent key={selected.id} release={selected} />}
        </>
    );
};

export default function DiscoverAlbumRoute() {
    const { groupId = '' } = useParams();
    return (
        <DiscoveryShell>
            <AlbumContent groupId={groupId} key={groupId} />
        </DiscoveryShell>
    );
}
