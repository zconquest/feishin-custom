import { useQueries, useQuery } from '@tanstack/react-query';
import { ReactNode, Ref, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import styles from './discovery.module.css';

import { queryKeys } from '/@/renderer/api/query-keys';
import { runAvailabilityCheck } from '/@/renderer/features/discovery/api/availability-check-queue';
import {
    discoveryApi,
    discoveryAvailable,
    discoveryQueries,
} from '/@/renderer/features/discovery/api/discovery-api';
import { fetchDiscoveryLibrary } from '/@/renderer/features/discovery/api/discovery-library';
import {
    AlbumCard,
    CacheNotice,
    DiscoveryError,
} from '/@/renderer/features/discovery/components/discovery-shared';
import {
    getDiscoveryAlbumCandidates,
    matchReleaseAvailability,
} from '/@/renderer/features/discovery/utils/availability';
import {
    getNativeDiscoveryAlbum,
    getRemainingLocalAlbums,
} from '/@/renderer/features/discovery/utils/native-album';
import { useCurrentServerId } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { Checkbox } from '/@/shared/components/checkbox/checkbox';
import { Group } from '/@/shared/components/group/group';
import { Select } from '/@/shared/components/select/select';
import { Stack } from '/@/shared/components/stack/stack';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { Text } from '/@/shared/components/text/text';
import { useLocalStorage } from '/@/shared/hooks/use-local-storage';
import { DiscoveryArtist } from '/@/shared/types/discovery';
import { Album } from '/@/shared/types/domain-types';

export const ArtistIdentitySearch = ({
    initialName = '',
    inputRef,
    onSelect,
}: {
    initialName?: string;
    inputRef?: Ref<HTMLInputElement>;
    onSelect?: (artist: DiscoveryArtist) => void;
}) => {
    const { t } = useTranslation();
    const [input, setInput] = useState(initialName);
    const [query, setQuery] = useState('');
    const search = useQuery({
        enabled: discoveryAvailable() && Boolean(query),
        queryFn: () => discoveryApi().searchArtists(query),
        queryKey: queryKeys.discovery.metadata('search-artists', query),
        staleTime: 3600000,
    });
    return (
        <Stack gap="sm">
            <form
                onSubmit={(event) => {
                    event.preventDefault();
                    setQuery(input.trim());
                }}
            >
                <Group align="end">
                    <TextInput
                        label={t('discovery.artistSearch')}
                        onChange={(event) => setInput(event.currentTarget.value)}
                        ref={inputRef}
                        value={input}
                    />
                    <Button disabled={!input.trim()} loading={search.isFetching} type="submit">
                        {t('discovery.search')}
                    </Button>
                </Group>
            </form>
            {search.error && (
                <DiscoveryError error={search.error} retry={() => void search.refetch()} />
            )}
            <CacheNotice result={search.data} />
            {search.data?.data.length === 0 && <Text>{t('discovery.noResults')}</Text>}
            {search.data?.data.map((artist) => (
                <article key={artist.id}>
                    <Text fw={600}>{artist.name}</Text>
                    <Text size="sm">
                        {[artist.type, artist.country, artist.disambiguation]
                            .filter(Boolean)
                            .join(' · ')}
                    </Text>
                    {artist.aliases.length > 0 && (
                        <Text size="sm" variant="secondary">
                            {t('discovery.aliases')}: {artist.aliases.join(', ')}
                        </Text>
                    )}
                    {onSelect ? (
                        <Button onClick={() => onSelect(artist)}>
                            {t('discovery.chooseArtist')}
                        </Button>
                    ) : (
                        <Link to={`/explore/artist/${artist.id}`}>
                            {t('discovery.viewDiscography')}
                        </Link>
                    )}
                </article>
            ))}
        </Stack>
    );
};

interface EmbeddedDiscographyProps {
    embedded?: boolean;
    localAlbums?: Album[];
    renderLocalAlbum?: (album: Album) => ReactNode;
    searchInputRef?: Ref<HTMLInputElement>;
}

export const DiscoveryDiscography = ({
    artist,
    embedded = false,
    localAlbums = [],
    localArtistId,
    renderLocalAlbum,
    searchInputRef,
}: EmbeddedDiscographyProps & {
    artist: DiscoveryArtist;
    localArtistId?: string;
}) => {
    const { t } = useTranslation();
    const serverId = useCurrentServerId();
    const [unofficial, setUnofficial] = useState(false);
    const [type, setType] = useState('all');
    const [availability, setAvailability] = useState('all');
    const [year, setYear] = useState('');
    const [title, setTitle] = useState('');
    const [page, setPage] = useState(0);
    const [selectedLocal, setSelectedLocal] = useState<string | undefined>(localArtistId);
    const discography = useQuery(discoveryQueries.discography(artist.id, unofficial));
    const library = useQuery({
        queryFn: ({ signal }) =>
            fetchDiscoveryLibrary({ artist, localArtistId: selectedLocal, serverId, signal }),
        queryKey: queryKeys.discovery.library(serverId, artist.id, selectedLocal),
        staleTime: 60000,
    });
    const groups = discography.data?.data ?? [];
    const albums = library.data?.albums ?? [];
    // Only groups with a plausible local candidate need a remote edition/track lookup.
    const candidates = groups.filter(
        (group) => getDiscoveryAlbumCandidates(group, albums).length > 0,
    );
    const visibleIds = useRef(new Set<string>());
    const checked = useQueries({
        queries: candidates.map((group) => ({
            enabled: Boolean(library.data) && !library.data?.ambiguous,
            queryFn: ({ signal }) =>
                runAvailabilityCheck(
                    async () => {
                        signal.throwIfAborted();
                        const editions = (await discoveryApi().editions(group.id, unofficial)).data;
                        signal.throwIfAborted();
                        const localIds = getDiscoveryAlbumCandidates(group, albums).map((album) =>
                            album.mbzId?.toLowerCase(),
                        );
                        const edition =
                            editions.find((item) => localIds.includes(item.id.toLowerCase())) ??
                            editions[0];
                        if (!edition) throw new Error(t('discovery.noEditions'));
                        const release = (await discoveryApi().release(edition.id)).data;
                        signal.throwIfAborted();
                        return {
                            releaseId: release.id,
                            ...matchReleaseAvailability(release, albums),
                        };
                    },
                    signal,
                    () => (visibleIds.current.has(group.id) ? 1 : 0),
                ),
            queryKey: queryKeys.discovery.metadata(
                'availability',
                serverId,
                artist.id,
                selectedLocal,
                group.id,
                library.dataUpdatedAt,
                unofficial,
            ),
            retry: 1,
            staleTime: 60000,
        })),
    });
    const states = new Map(candidates.map((group, index) => [group.id, checked[index]]));
    const stateFor = (id: string) => {
        if (!library.data || library.data.ambiguous || library.error) return 'unknown';
        if (!states.has(id)) return 'missing';
        return states.get(id)?.error ? 'unknown' : (states.get(id)?.data?.state ?? 'checking');
    };
    const filtered = groups.filter(
        (group) =>
            (type === 'all' || group.primaryType === type || group.secondaryTypes.includes(type)) &&
            (!year || group.date.startsWith(year)) &&
            group.title.toLocaleLowerCase().includes(title.trim().toLocaleLowerCase()) &&
            (availability === 'all' || stateFor(group.id) === availability),
    );
    visibleIds.current = new Set(
        filtered.slice(page * 24, (page + 1) * 24).map((group) => group.id),
    );
    const types = [
        ...new Set(
            groups.flatMap((group) => [group.primaryType, ...group.secondaryTypes]).filter(Boolean),
        ),
    ].sort();
    const visible = filtered.slice(page * 24, (page + 1) * 24);
    const nativeAlbums = new Map(
        filtered.map((group) => [
            group.id,
            stateFor(group.id) === 'downloaded'
                ? getNativeDiscoveryAlbum(states.get(group.id)?.data, albums)
                : undefined,
        ]),
    );
    // Deduplicate only verified native representations in the filtered catalog, including later pages.
    const representedIds = new Set(
        [...nativeAlbums.values()].flatMap((album) => (album ? [album.id] : [])),
    );
    const allLocalAlbums = [
        ...new Map([...localAlbums, ...albums].map((album) => [album.id, album])).values(),
    ];
    const unmatched = embedded
        ? getRemainingLocalAlbums(allLocalAlbums, representedIds, {
              availability,
              title,
              type,
              year,
          })
        : albums.filter(
              (album) =>
                  !groups.some((group) => getDiscoveryAlbumCandidates(group, [album]).length > 0),
          );
    return (
        <section className={styles.discography}>
            {!embedded && <h2>{t('discovery.fullDiscography')}</h2>}
            <Text size="sm" variant="secondary">
                {t('discovery.editionNotice')}
            </Text>
            <div className={styles.filters}>
                <TextInput
                    label={t('discovery.albumSearch')}
                    onChange={(event) => {
                        setTitle(event.currentTarget.value);
                        setPage(0);
                    }}
                    ref={searchInputRef}
                    value={title}
                />
                <Select
                    data={[
                        { label: t('discovery.all'), value: 'all' },
                        ...types.map((value) => ({ label: value, value })),
                    ]}
                    label={t('discovery.releaseType')}
                    onChange={(value) => {
                        setType(value ?? 'all');
                        setPage(0);
                    }}
                    value={type}
                />
                <TextInput
                    label={t('discovery.year')}
                    onChange={(event) => {
                        setYear(event.currentTarget.value.replace(/[^0-9]/g, '').slice(0, 4));
                        setPage(0);
                    }}
                    placeholder="2020"
                    value={year}
                />
                <Select
                    data={['all', 'downloaded', 'partial', 'missing', 'checking', 'unknown'].map(
                        (value) => ({ label: t(`discovery.${value}`), value }),
                    )}
                    label={t('discovery.availability')}
                    onChange={(value) => {
                        setAvailability(value ?? 'all');
                        setPage(0);
                    }}
                    value={availability}
                />
                <Checkbox
                    checked={unofficial}
                    label={t('discovery.unofficial')}
                    onChange={(event) => {
                        setUnofficial(event.currentTarget.checked);
                        setPage(0);
                    }}
                />
            </div>
            {discography.isPending && <Text role="status">{t('discovery.loading')}</Text>}
            {discography.error && (
                <DiscoveryError
                    error={discography.error}
                    retry={() => void discography.refetch()}
                />
            )}
            <CacheNotice result={discography.data} />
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
                        onChange={(value) => setSelectedLocal(value ?? undefined)}
                        value={selectedLocal ?? null}
                    />
                </Stack>
            )}
            <div className={embedded ? styles.nativeGrid : styles.grid}>
                {visible.map((album) =>
                    nativeAlbums.get(album.id) && renderLocalAlbum ? (
                        <article
                            className={styles.nativeGridItem}
                            data-discovery-group-id={album.id}
                            data-local-album-id={nativeAlbums.get(album.id)?.id}
                            key={album.id}
                        >
                            {renderLocalAlbum(nativeAlbums.get(album.id)!)}
                            <Text role="status" size="sm">
                                {t('discovery.downloaded')}
                            </Text>
                        </article>
                    ) : (
                        <AlbumCard
                            album={album}
                            key={album.id}
                            poster={embedded}
                            releaseId={states.get(album.id)?.data?.releaseId}
                            status={
                                <>
                                    <Text role="status" size="sm">
                                        {t(`discovery.${stateFor(album.id)}`)}
                                    </Text>
                                    {states.get(album.id)?.data && (
                                        <Link
                                            to={`/explore/album/${album.id}?releaseId=${states.get(album.id)?.data?.releaseId}`}
                                        >
                                            {t('discovery.matchedEdition')}
                                        </Link>
                                    )}
                                    {states.get(album.id)?.error && (
                                        <Button
                                            onClick={() => void states.get(album.id)?.refetch()}
                                            size="xs"
                                        >
                                            {t('discovery.retry')}
                                        </Button>
                                    )}
                                </>
                            }
                        />
                    ),
                )}
            </div>
            {discography.data && filtered.length === 0 && <Text>{t('discovery.noResults')}</Text>}
            <Group mt="md">
                <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
                    {t('discovery.previous')}
                </Button>
                <Text>
                    {page + 1} / {Math.max(1, Math.ceil(filtered.length / 24))}
                </Text>
                <Button
                    disabled={(page + 1) * 24 >= filtered.length}
                    onClick={() => setPage(page + 1)}
                >
                    {t('discovery.next')}
                </Button>
            </Group>
            {unmatched.length > 0 && (
                <>
                    <h3>{t(embedded ? 'discovery.otherLocalEditions' : 'discovery.localOnly')}</h3>
                    <div className={embedded ? styles.nativeGrid : undefined}>
                        {unmatched.map((album) =>
                            renderLocalAlbum ? (
                                <div
                                    className={styles.nativeGridItem}
                                    data-local-album-id={album.id}
                                    key={album.id}
                                >
                                    {renderLocalAlbum(album)}
                                </div>
                            ) : (
                                <Text key={album.id}>
                                    <Link to={`/library/albums/${album.id}`}>{album.name}</Link>
                                </Text>
                            ),
                        )}
                    </div>
                </>
            )}
        </section>
    );
};

export const DiscoveryArtistSection = ({
    embedded = false,
    id,
    localAlbums = [],
    localArtistId,
    name,
    renderLocalAlbum,
    searchInputRef,
}: EmbeddedDiscographyProps & {
    id?: null | string;
    localArtistId?: string;
    name: string;
}) => {
    const { t } = useTranslation();
    const [identities, setIdentities] = useLocalStorage<Record<string, string>>({
        defaultValue: {},
        key: 'discovery-artist-identities',
    });
    const serverId = useCurrentServerId();
    const identityKey = `${serverId}:${localArtistId}`;
    const selected = id || identities[identityKey] || '';
    const artist = useQuery(discoveryQueries.artist(selected));
    if (!discoveryAvailable()) return null;
    return (
        <Stack className={styles.discography} gap="md" mt={embedded ? undefined : 'xl'}>
            {!embedded && <h2>{t('discovery.title')}</h2>}
            {!selected ? (
                <>
                    <Text>{t('discovery.selectIdentity')}</Text>
                    <ArtistIdentitySearch
                        initialName={name}
                        inputRef={searchInputRef}
                        onSelect={(item) =>
                            setIdentities((current) => ({ ...current, [identityKey]: item.id }))
                        }
                    />
                </>
            ) : (
                <>
                    {artist.isPending && <Text>{t('discovery.loading')}</Text>}
                    {artist.error && (
                        <DiscoveryError error={artist.error} retry={() => void artist.refetch()} />
                    )}
                    {artist.data && (
                        <DiscoveryDiscography
                            artist={artist.data.data}
                            embedded={embedded}
                            key={selected}
                            localAlbums={localAlbums}
                            // A trusted MBID covers every exact local alias; manual identity choices stay scoped.
                            localArtistId={id ? undefined : localArtistId}
                            renderLocalAlbum={renderLocalAlbum}
                            searchInputRef={searchInputRef}
                        />
                    )}
                    {!id && (
                        <Button
                            onClick={() =>
                                setIdentities((current) => {
                                    const next = { ...current };
                                    delete next[identityKey];
                                    return next;
                                })
                            }
                            variant="subtle"
                        >
                            {t('discovery.changeArtist')}
                        </Button>
                    )}
                </>
            )}
            {embedded && !artist.data && renderLocalAlbum && localAlbums.length > 0 && (
                <div className={styles.nativeGrid}>
                    {localAlbums.map((album) => (
                        <div
                            className={styles.nativeGridItem}
                            data-local-album-id={album.id}
                            key={album.id}
                        >
                            {renderLocalAlbum(album)}
                        </div>
                    ))}
                </div>
            )}
        </Stack>
    );
};
