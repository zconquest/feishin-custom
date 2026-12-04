import { ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import styles from './discovery.module.css';

import { NativeScrollArea } from '/@/renderer/components/native-scroll-area/native-scroll-area';
import { discoveryAvailable } from '/@/renderer/features/discovery/api/discovery-api';
import { AppRoute } from '/@/renderer/router/routes';
import { Button } from '/@/shared/components/button/button';
import { Stack } from '/@/shared/components/stack/stack';
import { Text } from '/@/shared/components/text/text';
import { DiscoveryAlbum, DiscoveryResult } from '/@/shared/types/discovery';

export const DiscoveryShell = ({ children }: { children: ReactNode }) => {
    const { t } = useTranslation();
    return (
        <NativeScrollArea>
            <main className={styles.page}>
                <Link to={AppRoute.EXPLORE}>{t('discovery.title')}</Link>
                {discoveryAvailable() ? children : <Text>{t('discovery.desktop')}</Text>}
            </main>
        </NativeScrollArea>
    );
};
export const DiscoveryError = ({ error, retry }: { error: unknown; retry: () => void }) => {
    const { t } = useTranslation();
    return (
        <Stack gap="xs" role="alert">
            <Text>{error instanceof Error ? error.message : t('discovery.failed')}</Text>
            <Button onClick={retry}>{t('discovery.retry')}</Button>
        </Stack>
    );
};
export const CacheNotice = ({ result }: { result?: DiscoveryResult<unknown> }) => {
    const { t } = useTranslation();
    return result?.stale ? (
        <Text role="status">
            {t('discovery.cached', { date: new Date(result.fetchedAt).toLocaleString() })}
        </Text>
    ) : null;
};
export const Cover = ({
    id,
    release = false,
    title,
}: {
    id: string;
    release?: boolean;
    title: string;
}) => {
    const [failed, setFailed] = useState(false);
    const [loaded, setLoaded] = useState(false);
    return (
        <div className={styles.cover}>
            {!loaded && (
                <span aria-label={title} role="img">
                    ♫
                </span>
            )}
            {!failed && (
                <img
                    alt={title}
                    loading="lazy"
                    onError={() => setFailed(true)}
                    onLoad={() => setLoaded(true)}
                    src={`https://coverartarchive.org/${release ? 'release' : 'release-group'}/${id}/front-250`}
                    style={{ visibility: loaded ? 'visible' : 'hidden' }}
                />
            )}
        </div>
    );
};
export const AlbumCard = ({
    album,
    poster = false,
    releaseId,
    status,
}: {
    album: DiscoveryAlbum;
    poster?: boolean;
    releaseId?: string;
    status?: ReactNode;
}) => (
    <article
        className={
            poster ? `${styles.card} ${styles.nativeGridItem} ${styles.poster}` : styles.card
        }
        data-discovery-group-id={album.id}
    >
        <Link
            to={`${AppRoute.EXPLORE}/album/${album.id}${releaseId ? `?releaseId=${encodeURIComponent(releaseId)}` : ''}`}
        >
            <Cover id={album.id} title={album.title} />
            <Text fw={600}>{album.title}</Text>
        </Link>
        <Text>{album.artist}</Text>
        <Text size="sm" variant="secondary">
            {[album.date, album.primaryType, ...album.secondaryTypes].filter(Boolean).join(' · ')}
        </Text>
        {status}
    </article>
);
