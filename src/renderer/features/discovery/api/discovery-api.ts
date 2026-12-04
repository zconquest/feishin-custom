import { queryOptions } from '@tanstack/react-query';
import isElectron from 'is-electron';

import { queryKeys } from '/@/renderer/api/query-keys';

export const discoveryAvailable = () => isElectron() && Boolean(window.api?.discovery);
export const discoveryApi = () => {
    if (!discoveryAvailable())
        throw new Error('Music discovery requires the Feishin desktop application.');
    return window.api.discovery;
};
export const discoveryQueries = {
    artist: (id: string) =>
        queryOptions({
            enabled: discoveryAvailable() && Boolean(id),
            queryFn: () => discoveryApi().artist(id),
            queryKey: queryKeys.discovery.metadata('artist', id),
            staleTime: 3600000,
        }),
    discography: (id: string, unofficial: boolean) =>
        queryOptions({
            enabled: discoveryAvailable() && Boolean(id),
            queryFn: () => discoveryApi().discography(id, unofficial),
            queryKey: queryKeys.discovery.metadata('discography', id, unofficial),
            staleTime: 3600000,
        }),
    editions: (id: string, unofficial = false) =>
        queryOptions({
            enabled: discoveryAvailable() && Boolean(id),
            queryFn: () => discoveryApi().editions(id, unofficial),
            queryKey: queryKeys.discovery.metadata('editions', id, unofficial),
            staleTime: 3600000,
        }),
    release: (id: string) =>
        queryOptions({
            enabled: discoveryAvailable() && Boolean(id),
            queryFn: () => discoveryApi().release(id),
            queryKey: queryKeys.discovery.metadata('release', id),
            staleTime: 3600000,
        }),
};
