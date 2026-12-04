import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { discoveryQueries } from '/@/renderer/features/discovery/api/discovery-api';
import { DiscoveryDiscography } from '/@/renderer/features/discovery/components/discovery-discography';
import {
    CacheNotice,
    DiscoveryError,
    DiscoveryShell,
} from '/@/renderer/features/discovery/components/discovery-shared';
import { Text } from '/@/shared/components/text/text';
import { useLocalStorage } from '/@/shared/hooks/use-local-storage';
import { DiscoveryArtist } from '/@/shared/types/discovery';

export default function DiscoverArtistRoute() {
    const { t } = useTranslation();
    const { id = '' } = useParams();
    const artist = useQuery(discoveryQueries.artist(id));
    const [, setRecent] = useLocalStorage<DiscoveryArtist[]>({
        defaultValue: [],
        key: 'discovery-recent-artists',
    });
    useEffect(() => {
        if (artist.data) {
            const item = artist.data.data;
            setRecent((current) =>
                [item, ...current.filter((entry) => entry.id !== item.id)].slice(0, 20),
            );
        }
    }, [artist.data, setRecent]);
    return (
        <DiscoveryShell>
            {artist.isPending && <Text>{t('discovery.loading')}</Text>}
            {artist.error && (
                <DiscoveryError error={artist.error} retry={() => void artist.refetch()} />
            )}
            {artist.data && (
                <>
                    <h1>{artist.data.data.name}</h1>
                    <Text>{artist.data.data.disambiguation}</Text>
                    <CacheNotice result={artist.data} />
                    <DiscoveryDiscography artist={artist.data.data} key={id} />
                </>
            )}
        </DiscoveryShell>
    );
}
