import isElectron from 'is-electron';
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';

import {
    handlePhoneRemoteRequest,
    type PhoneRemoteRequest,
    PhoneRemoteRequestError,
    seekPhoneRemote,
} from './phone-remote-requests';

import { usePlayer } from '/@/renderer/features/player/context/player-context';
import { useCurrentServer } from '/@/renderer/store';
import { useAuthStore } from '/@/renderer/store/auth.store';
import { logger } from '/@/renderer/utils/logger';
import { Button } from '/@/shared/components/button/button';
import { Group } from '/@/shared/components/group/group';
import { Modal } from '/@/shared/components/modal/modal';
import { Stack } from '/@/shared/components/stack/stack';
import { Text } from '/@/shared/components/text/text';

type RemoteCommand = 'back15' | 'forward15' | 'next' | 'previous' | 'toggle';
type Session = { code: string; hostToken: string };

const useRemoteDialog = create(() => ({ opened: false }));
const closeDialog = () => useRemoteDialog.setState({ opened: false });
const openDialog = () => useRemoteDialog.setState({ opened: true });
const toggleDialog = () => useRemoteDialog.setState((state) => ({ opened: !state.opened }));
const isPhoneRemoteEnabled = () =>
    !isElectron() &&
    (window as Window & { FEISHIN_TV_WORD_LYRICS?: boolean }).FEISHIN_TV_WORD_LYRICS === true;

class RemoteSessionExpired extends Error {}

const post = async (path: string, body: object, signal?: AbortSignal): Promise<unknown> => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    const timeout = setTimeout(abort, 25000);
    try {
        const response = await fetch(`/tv-api/remote/${path}`, {
            body: JSON.stringify(body),
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            method: 'POST',
            redirect: 'error',
            signal: controller.signal,
        });
        if (response.status === 401 || response.status === 404 || response.status === 410)
            throw new RemoteSessionExpired('The phone remote session expired. Pair again.');
        if (!response.ok) throw new Error('Could not connect the phone remote. Try again.');
        return (await response.json()) as unknown;
    } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
    }
};

const disconnect = (hostToken: string) => {
    void post('disconnect', { hostToken }).catch((error) => {
        if (error instanceof RemoteSessionExpired) return;
        logger.warn('Could not disconnect phone remote session', { error });
    });
};

export const PhoneRemoteButton = () => {
    const server = useCurrentServer();
    if (!isPhoneRemoteEnabled() || !server?.userId) return null;
    return (
        <Button
            onClick={(event) => {
                event.stopPropagation();
                openDialog();
            }}
            size="xs"
            variant="subtle"
        >
            Phone remote
        </Button>
    );
};

export const PhoneRemoteHost = () => {
    const server = useCurrentServer();
    const authenticatedServerId = server?.userId
        ? JSON.stringify([server.id, server.userId])
        : null;
    const player = usePlayer();
    const playerRef = useRef(player);
    const createRequest = useRef<AbortController | null>(null);
    const sessionRef = useRef<null | Session>(null);
    const { opened } = useRemoteDialog();
    const [session, setSession] = useState<null | Session>(null);
    const [busy, setBusy] = useState(false);
    const [paired, setPaired] = useState(false);
    const [error, setError] = useState('');
    const enabled = isPhoneRemoteEnabled() && !!authenticatedServerId;

    useEffect(() => {
        playerRef.current = player;
    }, [player]);

    useEffect(() => {
        createRequest.current?.abort();
        sessionRef.current = null;
        setSession(null);
        setPaired(false);
        setError('');
        setBusy(false);
        return () => createRequest.current?.abort();
    }, [authenticatedServerId]);

    useEffect(() => {
        if (!enabled || !session) return;
        const controller = new AbortController();
        sessionRef.current = session;
        const isActive = () => {
            const currentServer = useAuthStore.getState().currentServer;
            return (
                !controller.signal.aborted &&
                sessionRef.current?.hostToken === session.hostToken &&
                !!currentServer?.userId &&
                JSON.stringify([currentServer.id, currentServer.userId]) === authenticatedServerId
            );
        };
        const requestIds = new Set<string>();
        let mutation = Promise.resolve();
        const replyToRequest = async (request: PhoneRemoteRequest, deadline: number) => {
            const requestController = new AbortController();
            const abort = () => requestController.abort();
            controller.signal.addEventListener('abort', abort, { once: true });
            const remaining = deadline - Date.now();
            const timeout = setTimeout(abort, Math.max(0, remaining));
            const requestIsActive = () => isActive() && Date.now() < deadline;
            let result: { data: unknown } | { error: string };
            try {
                result = {
                    data: await handlePhoneRemoteRequest(
                        request,
                        playerRef.current,
                        requestIsActive,
                        requestController.signal,
                    ),
                };
            } catch (failure) {
                result = {
                    error:
                        requestController.signal.aborted || Date.now() >= deadline
                            ? 'The request timed out. Try again.'
                            : failure instanceof PhoneRemoteRequestError
                              ? failure.message
                              : 'The request could not be completed. Try again.',
                };
            }
            clearTimeout(timeout);
            controller.signal.removeEventListener('abort', abort);
            if (!isActive()) return;
            try {
                await post(
                    'reply',
                    { hostToken: session.hostToken, requestId: request.requestId, ...result },
                    controller.signal,
                );
            } catch (failure) {
                if (isActive() && !(failure instanceof RemoteSessionExpired))
                    logger.warn('Could not send phone remote response', { error: failure });
            }
        };
        let retry: ReturnType<typeof setTimeout> | undefined;
        const listen = async () => {
            while (!controller.signal.aborted) {
                try {
                    const response = (await post(
                        'listen',
                        { hostToken: session.hostToken },
                        controller.signal,
                    )) as null | { commands?: unknown; paired?: unknown; requests?: unknown };
                    if (
                        !response ||
                        typeof response.paired !== 'boolean' ||
                        !Array.isArray(response.commands) ||
                        response.commands.length > 100 ||
                        !response.commands.every((command: unknown) =>
                            ['back15', 'forward15', 'next', 'previous', 'toggle'].includes(
                                command as string,
                            ),
                        ) ||
                        (response.requests !== undefined &&
                            (!Array.isArray(response.requests) || response.requests.length > 32))
                    )
                        throw new Error('The phone remote returned an invalid response.');
                    if (!isActive()) return;
                    setPaired(response.paired);
                    setError('');
                    if (!response.paired) continue;
                    for (const command of response.commands as RemoteCommand[]) {
                        if (!isActive()) return;
                        if (command === 'back15' || command === 'forward15')
                            seekPhoneRemote(command);
                        if (command === 'previous') playerRef.current.mediaPrevious(false, true);
                        if (command === 'toggle') playerRef.current.mediaTogglePlayPause();
                        if (command === 'next') playerRef.current.mediaNext(false);
                    }
                    for (const value of (response.requests ?? []) as unknown[]) {
                        if (!value || typeof value !== 'object') continue;
                        const request = value as PhoneRemoteRequest;
                        if (
                            typeof request.requestId !== 'string' ||
                            !request.requestId ||
                            request.requestId.length > 100 ||
                            requestIds.has(request.requestId)
                        )
                            continue;
                        requestIds.add(request.requestId);
                        if (requestIds.size > 256)
                            requestIds.delete(requestIds.values().next().value!);
                        const timeoutMs =
                            typeof request.timeoutMs === 'number' &&
                            Number.isFinite(request.timeoutMs)
                                ? Math.max(0, Math.min(10000, request.timeoutMs - 250))
                                : 10000;
                        const deadline = Date.now() + timeoutMs;
                        if (request.action === 'queue' || request.action === 'search')
                            void replyToRequest(request, deadline);
                        else mutation = mutation.then(() => replyToRequest(request, deadline));
                    }
                } catch (failure) {
                    if (controller.signal.aborted) return;
                    if (failure instanceof RemoteSessionExpired) {
                        sessionRef.current = null;
                        setSession(null);
                        setPaired(false);
                        setError(failure.message);
                        return;
                    }
                    setError('Phone remote connection interrupted. Reconnecting…');
                    await new Promise<void>((resolve) => {
                        const finish = () => {
                            clearTimeout(retry);
                            controller.signal.removeEventListener('abort', finish);
                            resolve();
                        };
                        retry = setTimeout(finish, 1000);
                        controller.signal.addEventListener('abort', finish, { once: true });
                    });
                }
            }
        };
        void listen();
        return () => {
            controller.abort();
            if (sessionRef.current?.hostToken === session.hostToken) sessionRef.current = null;
            clearTimeout(retry);
            disconnect(session.hostToken);
        };
    }, [authenticatedServerId, enabled, session]);

    const createSession = async () => {
        if (!enabled || createRequest.current) return;
        const controller = new AbortController();
        createRequest.current = controller;
        setBusy(true);
        setError('');
        sessionRef.current = null;
        setSession(null);
        setPaired(false);
        try {
            const response = (await post('create', {}, controller.signal)) as null | Session;
            if (controller.signal.aborted) return;
            if (
                !response ||
                typeof response.hostToken !== 'string' ||
                !response.hostToken ||
                typeof response.code !== 'string' ||
                !/^\d{8}$/.test(response.code)
            )
                throw new Error('The phone remote returned an invalid pairing code.');
            const nextSession = { code: response.code, hostToken: response.hostToken };
            sessionRef.current = nextSession;
            setSession(nextSession);
        } catch (failure) {
            if (!controller.signal.aborted)
                setError(failure instanceof Error ? failure.message : 'Phone pairing failed.');
        } finally {
            if (createRequest.current === controller) {
                createRequest.current = null;
                setBusy(false);
            }
        }
    };

    if (!enabled) return null;
    return (
        <Modal
            handlers={{ close: closeDialog, open: openDialog, toggle: toggleDialog }}
            opened={opened}
            title="Phone remote"
        >
            <Stack gap="md">
                <Text>
                    Open this address on your phone while connected to the same home network.
                </Text>
                <Text
                    component="a"
                    href={`${window.location.origin}/remote`}
                    rel="noreferrer"
                    target="_blank"
                >
                    {window.location.origin}/remote
                </Text>
                {session && (
                    <>
                        <Text>Enter this pairing code on your phone.</Text>
                        <Text aria-label="Pairing code" size="xl" weight={700}>
                            {session.code}
                        </Text>
                        <Text role="status">
                            {paired ? 'Phone connected' : 'Waiting for your phone'}
                        </Text>
                        <Text isMuted size="sm">
                            You can close this window and keep using Lyric Visual.
                        </Text>
                    </>
                )}
                {error && <Text role="alert">{error}</Text>}
                <Group justify="flex-end">
                    {session && (
                        <Button
                            onClick={() => {
                                sessionRef.current = null;
                                setSession(null);
                                setPaired(false);
                                setError('');
                            }}
                        >
                            Stop remote
                        </Button>
                    )}
                    <Button loading={busy} onClick={() => void createSession()}>
                        {session ? 'Pair again' : 'Create pairing code'}
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
};
