// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, renderHook} from '@testing-library/react';
import type {VideoTrack} from 'livekit-client';
import {CALL_EVENT} from 'src/clients/call/constants';
import {CameraState} from 'src/clients/call/types';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';

import {useCameraTrack} from './use_camera_track';

const makeTrack = () => ({}) as VideoTrack;

describe('useCameraTrack', () => {
    let client: FakeCallClient;
    const originalCallsClient = window.callsClient;

    beforeEach(() => {
        client = installFakeCallClient();
    });

    afterEach(() => {
        window.callsClient = originalCallsClient;
    });

    test('reads the initial track', () => {
        const track = makeTrack();
        client.cameras.set('s1', {state: CameraState.Ready, track});

        const {result} = renderHook(() => useCameraTrack('s1'));

        expect(result.current).toEqual({state: CameraState.Ready, track});
    });

    test('is off without a call client', () => {
        window.callsClient = undefined;

        const {result} = renderHook(() => useCameraTrack('s1'));

        expect(result.current).toEqual({state: CameraState.Off, track: null});
    });

    test('follows its own session\'s camera from loading to ready to off', () => {
        const {result} = renderHook(() => useCameraTrack('s1'));
        expect(result.current.state).toBe(CameraState.Off);

        act(() => client.setCamera('s1', {state: CameraState.Loading, track: null}));
        expect(result.current).toEqual({state: CameraState.Loading, track: null});

        const track = makeTrack();
        act(() => client.setCamera('s1', {state: CameraState.Ready, track}));
        expect(result.current).toEqual({state: CameraState.Ready, track});

        act(() => client.setCamera('s1', {state: CameraState.Off, track: null}));
        expect(result.current).toEqual({state: CameraState.Off, track: null});
    });

    test('ignores other sessions and does not re-render for them', () => {
        let renders = 0;
        const {result} = renderHook(() => {
            renders++;
            return useCameraTrack('s1');
        });
        const rendersBefore = renders;
        const before = result.current;

        act(() => client.setCamera('s2', {state: CameraState.Ready, track: makeTrack()}));

        expect(result.current).toBe(before);
        expect(renders).toBe(rendersBefore);
    });

    test('keeps the same object when an event reports no change', () => {
        const track = makeTrack();
        client.cameras.set('s1', {state: CameraState.Ready, track});
        const {result} = renderHook(() => useCameraTrack('s1'));
        const before = result.current;

        act(() => client.setCamera('s1', {state: CameraState.Ready, track}));

        expect(result.current).toBe(before);
    });

    test('switches to the new session when sessionID changes', () => {
        const track = makeTrack();
        client.cameras.set('s2', {state: CameraState.Ready, track});
        const {result, rerender} = renderHook(({sessionID}) => useCameraTrack(sessionID), {initialProps: {sessionID: 's1'}});
        expect(result.current.state).toBe(CameraState.Off);

        rerender({sessionID: 's2'});

        expect(result.current).toEqual({state: CameraState.Ready, track});
        expect(client.cameraWatchCount('s1')).toBe(0);
        expect(client.cameraWatchCount('s2')).toBe(1);
    });

    // One watch per tile on the client, not a CAMERA_CHANGED listener per tile.
    test('watches its session on the client instead of listening to every camera change', () => {
        const {unmount} = renderHook(() => useCameraTrack('s1'));
        expect(client.cameraWatchCount('s1')).toBe(1);
        expect(client.listenerCount(CALL_EVENT.CAMERA_CHANGED)).toBe(0);

        unmount();

        expect(client.cameraWatchCount('s1')).toBe(0);
    });

    test('watches the camera while mounted and moves the watch when the session changes', () => {
        const releases: Record<string, jest.Mock> = {s1: jest.fn(), s2: jest.fn()};
        client.watchCamera.mockImplementation((sessionID: string) => releases[sessionID]);

        const {rerender, unmount} = renderHook(({sessionID}) => useCameraTrack(sessionID), {initialProps: {sessionID: 's1'}});
        expect(client.watchCamera).toHaveBeenCalledWith('s1', expect.any(Function));

        rerender({sessionID: 's2'});
        expect(releases.s1).toHaveBeenCalledTimes(1);
        expect(client.watchCamera).toHaveBeenCalledWith('s2', expect.any(Function));

        unmount();
        expect(releases.s2).toHaveBeenCalledTimes(1);
    });

    test('reads the camera after starting to watch it, since watching can change its state', () => {
        const track = makeTrack();
        client.watchCamera.mockImplementation((sessionID: string) => {
            client.cameras.set(sessionID, {state: CameraState.Ready, track});
            return () => undefined;
        });

        const {result} = renderHook(() => useCameraTrack('s1'));

        expect(result.current).toEqual({state: CameraState.Ready, track});
    });

    test('stops watching when the window it is shown in closes', () => {
        const release = jest.fn();
        client.watchCamera.mockImplementation(() => release);
        renderHook(() => useCameraTrack('s1'));

        window.dispatchEvent(new Event('pagehide'));

        expect(release).toHaveBeenCalledTimes(1);
    });
});
