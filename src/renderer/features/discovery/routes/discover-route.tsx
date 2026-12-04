import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import styles from '../components/discovery.module.css';

import { queryKeys } from '/@/renderer/api/query-keys';
import { discoveryApi, discoveryAvailable } from '/@/renderer/features/discovery/api/discovery-api';
import { ArtistIdentitySearch } from '/@/renderer/features/discovery/components/discovery-discography';
import {
    AlbumCard,
    CacheNotice,
    DiscoveryError,
    DiscoveryShell,
} from '/@/renderer/features/discovery/components/discovery-shared';
import { Button } from '/@/shared/components/button/button';
import { Group } from '/@/shared/components/group/group';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { Text } from '/@/shared/components/text/text';
import { useLocalStorage } from '/@/shared/hooks/use-local-storage';
import { DiscoveryArtist } from '/@/shared/types/discovery';

export default function DiscoverRoute() {
    const { t } = useTranslation();
    const [input, setInput] = useState('');
    const [query, setQuery] = useState('');
    const [recent] = useLocalStorage<DiscoveryArtist[]>({
        defaultValue: [],
        key: 'discovery-recent-artists',
    });
    const albums = useQuery({
        enabled: discoveryAvailable() && Boolean(query),
        queryFn: () => discoveryApi().searchAlbums(query),
        queryKey: queryKeys.discovery.metadata('search-albums', query),
        staleTime: 3600000,
    });
    const releases = useQuery({
        enabled: discoveryAvailable(),
        queryFn: () => discoveryApi().newReleases(),
        queryKey: queryKeys.discovery.metadata('new-releases'),
        staleTime: 3600000,
    });
    return (
        <DiscoveryShell>
            <h1>{t('discovery.title')}</h1>
            <Text>{t('discovery.introduction')}</Text>
            <h2>{t('discovery.artistSearch')}</h2>
            <ArtistIdentitySearch />
            <h2>{t('discovery.albumSearch')}</h2>
            <form
                onSubmit={(event) => {
                    event.preventDefault();
                    setQuery(input.trim());
                }}
            >
                <Group align="end">
                    <TextInput
                        label={t('discovery.albumSearch')}
                        onChange={(event) => setInput(event.currentTarget.value)}
                        value={input}
                    />
                    <Button disabled={!input.trim()} loading={albums.isFetching} type="submit">
                        {t('discovery.search')}
                    </Button>
                </Group>
            </form>
            {albums.error && (
                <DiscoveryError error={albums.error} retry={() => void albums.refetch()} />
            )}
            <CacheNotice result={albums.data} />
            {albums.data?.data.length === 0 && <Text>{t('discovery.noResults')}</Text>}
            <div className={styles.grid}>
                {albums.data?.data.map((album) => (
                    <AlbumCard album={album} key={album.id} />
                ))}
            </div>
            {recent.length > 0 && (
                <>
                    <h2>{t('discovery.recent')}</h2>
                    <Group>
                        {recent.map((artist) => (
                            <Link key={artist.id} to={`/explore/artist/${artist.id}`}>
                                {artist.name}
                            </Link>
                        ))}
                    </Group>
                </>
            )}
            <h2>{t('discovery.newReleases')}</h2>
            <Text size="sm" variant="secondary">
                {t('discovery.newReleaseNotice')}
            </Text>
            {releases.isPending && <Text>{t('discovery.loading')}</Text>}
            {releases.error && (
                <DiscoveryError error={releases.error} retry={() => void releases.refetch()} />
            )}
            <CacheNotice result={releases.data} />
            <div className={styles.grid}>
                {releases.data?.data.map((album) => (
                    <AlbumCard album={album} key={album.id} />
                ))}
            </div>
        </DiscoveryShell>
    );
}
