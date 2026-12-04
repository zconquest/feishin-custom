export type DiscoveryAlbum = {
    artist: string;
    artistIds: string[];
    date: string;
    id: string;
    primaryType: string;
    secondaryTypes: string[];
    title: string;
};

export type DiscoveryArtist = {
    aliases: string[];
    country: string;
    disambiguation: string;
    id: string;
    name: string;
    sortName: string;
    type: string;
};

export type DiscoveryEdition = {
    country: string;
    date: string;
    disambiguation: string;
    id: string;
    status: string;
    title: string;
    trackCount: number;
};

export type DiscoveryMedium = {
    format: string;
    position: number;
    title: string;
    trackCount: number;
    tracks: DiscoveryTrack[];
};

export type DiscoveryRelease = {
    artist: string;
    artistIds: string[];
    complete: boolean;
    date: string;
    groupId: string;
    id: string;
    media: DiscoveryMedium[];
    primaryType: string;
    secondaryTypes: string[];
    status: string;
    title: string;
    tracks: DiscoveryTrack[];
};

export type DiscoveryResult<T> = {
    cached: boolean;
    data: T;
    fetchedAt: string;
    stale: boolean;
};

export type DiscoveryTrack = {
    artist: string;
    artistIds: string[];
    disc: number;
    duration: null | number;
    id: string;
    number: string;
    position: number;
    recordingId: string;
    title: string;
};
