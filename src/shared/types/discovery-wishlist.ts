export type WishlistAlbumRequest = {
    artist: string;
    groupId: string;
    releaseId: string;
    title: string;
    year?: number;
};

export type WishlistAlbumResult = {
    groupId: string;
    query: string;
    status: 'added' | 'already-wishlisted' | 'not-wishlisted';
};

export type WishlistHealth = {
    available: boolean;
    message: string;
    nicotineVersion?: string;
};
