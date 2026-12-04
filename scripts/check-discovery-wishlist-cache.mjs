import { QueryClient } from '@tanstack/react-query';
import assert from 'node:assert/strict';

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const queryKey = ['discovery-wishlist', 'album-group'];
let resolveStatus;
const oldStatus = client
    .fetchQuery({
        queryFn: () =>
            new Promise((resolve) => {
                resolveStatus = resolve;
            }),
        queryKey,
    })
    .catch(() => undefined);
// This is the mutation lifecycle used by WishlistButton: cancel earlier reads before sending add.
await client.cancelQueries({ queryKey });
client.setQueryData(queryKey, { groupId: 'album-group', query: 'Artist Album', status: 'added' });
resolveStatus({ groupId: 'album-group', query: 'Artist Album', status: 'not-wishlisted' });
await oldStatus;
assert.equal(
    client.getQueryData(queryKey).status,
    'added',
    'An obsolete status response cannot overwrite a confirmed wishlist add',
);
await client.fetchQuery({
    queryFn: async () => ({
        groupId: 'album-group',
        query: 'Artist Album',
        status: 'not-wishlisted',
    }),
    queryKey,
});
assert.equal(
    client.getQueryData(queryKey).status,
    'not-wishlisted',
    'A subsequent explicit refresh can reflect a genuine removal',
);
client.clear();
console.log('PASS wishlist stale-response cancellation and later status refresh');
