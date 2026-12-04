import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { queryKeys } from '/@/renderer/api/query-keys';
import { discoveryApi } from '/@/renderer/features/discovery/api/discovery-api';
import { DiscoveryError } from '/@/renderer/features/discovery/components/discovery-shared';
import { Button } from '/@/shared/components/button/button';
import { Stack } from '/@/shared/components/stack/stack';
import { Text } from '/@/shared/components/text/text';
import { WishlistAlbumRequest } from '/@/shared/types/discovery-wishlist';

export const WishlistButton = ({ request }: { request: WishlistAlbumRequest }) => {
    const { t } = useTranslation();
    const client = useQueryClient();
    const key = queryKeys.discovery.wishlist(request.groupId);
    const status = useQuery({
        queryFn: () => discoveryApi().wishlistStatus(request),
        queryKey: key,
        retry: false,
        staleTime: 0,
    });
    const mutation = useMutation({
        mutationFn: () => discoveryApi().addWishlist(request),
        onMutate: async () => {
            await client.cancelQueries({ queryKey: key });
        },
        onSuccess: (result) => {
            client.setQueryData(key, result);
        },
    });
    const confirmed =
        status.data?.status === 'already-wishlisted' || status.data?.status === 'added';
    return (
        <Stack gap="xs">
            <Button
                disabled={confirmed || status.isPending || mutation.isPending}
                loading={mutation.isPending}
                onClick={() => mutation.mutate()}
            >
                {confirmed
                    ? t('discovery.wishlisted')
                    : mutation.isError
                      ? t('discovery.retryWishlist')
                      : t('discovery.addWishlist')}
            </Button>
            {confirmed && <Text size="sm">{status.data?.query}</Text>}
            {status.isPending && <Text role="status">{t('discovery.checkWishlist')}</Text>}
            {status.error && (
                <DiscoveryError error={status.error} retry={() => void status.refetch()} />
            )}
            {mutation.error && (
                <DiscoveryError error={mutation.error} retry={() => mutation.mutate()} />
            )}
        </Stack>
    );
};
