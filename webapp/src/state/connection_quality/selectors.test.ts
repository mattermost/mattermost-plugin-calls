// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {installFakeCallClient} from 'src/test_utils/fake_call_client';

import {connectionStateForSession, degradedConnectionsForCurrentCall, ownConnectionStateForCurrentCall} from './selectors';

describe('connection quality selectors', () => {
    const stateWith = (connectionQuality: Record<string, Record<string, string>>, channelID: string) => ({
        'plugins-com.mattermost.calls': {
            connectionQuality,
            clientStateReducer: {channelID},
        },
    } as unknown as Parameters<typeof degradedConnectionsForCurrentCall>[0]);

    const connectionQuality = {
        channelA: {s1: 'poor', s2: 'reconnecting'},
        channelB: {s3: 'poor'},
    };

    test('degradedConnectionsForCurrentCall returns the degraded sessions in the current call', () => {
        expect(degradedConnectionsForCurrentCall(stateWith(connectionQuality, 'channelA'))).toEqual({s1: 'poor', s2: 'reconnecting'});
    });

    test('degradedConnectionsForCurrentCall is empty when no session in the current call is degraded', () => {
        expect(degradedConnectionsForCurrentCall(stateWith(connectionQuality, 'channelC'))).toEqual({});
    });

    test.each([
        ['s1', 'poor'],
        ['s2', 'reconnecting'],
        ['s3', 'good'],
        ['unknown', 'good'],
    ])('connectionStateForSession(%s) is %s in the current call', (sessionID, expected) => {
        expect(connectionStateForSession(stateWith(connectionQuality, 'channelA'), sessionID)).toBe(expected);
    });

    describe('ownConnectionStateForCurrentCall', () => {
        const ownStateWith = (sessionIDs: string[]) => ({
            'plugins-com.mattermost.calls': {
                connectionQuality,
                clientStateReducer: {channelID: 'channelA'},
                sessions: {channelA: Object.fromEntries(sessionIDs.map((id) => [id, {session_id: id, user_id: 'user-id'}]))},
            },
        } as unknown as Parameters<typeof ownConnectionStateForCurrentCall>[0]);

        const installClient = (sessionID: string) => {
            const client = installFakeCallClient();
            client.channelID = 'channelA';
            client.getSessionID.mockReturnValue(sessionID);
        };

        afterEach(() => {
            window.callsClient = undefined;
        });

        test.each([
            ['s1', 'poor'],
            ['s2', 'reconnecting'],
            ['s4', 'good'],
        ])('reads our own session %s as %s', (sessionID, expected) => {
            installClient(sessionID);

            expect(ownConnectionStateForCurrentCall(ownStateWith([sessionID]))).toBe(expected);
        });

        test('is good while our session has not reached the store', () => {
            installClient('s1');

            expect(ownConnectionStateForCurrentCall(ownStateWith([]))).toBe('good');
        });
    });
});
