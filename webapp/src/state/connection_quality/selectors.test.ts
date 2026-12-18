// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {installFakeCallClient} from 'src/test_utils/fake_call_client';

import {connectionStateForSession, degradedConnectionsForCurrentCall, ownConnectionStateForCurrentCall} from './selectors';

describe('connection quality selectors', () => {
    const stateWith = (connectionQuality: Record<string, Record<string, string>>, channelID: string) => ({
        'plugins-com.mattermost.calls_v2': {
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

            expect(ownConnectionStateForCurrentCall(stateWith(connectionQuality, 'channelA'))).toBe(expected);
        });

        test('is good without a calls client', () => {
            expect(ownConnectionStateForCurrentCall(stateWith(connectionQuality, 'channelA'))).toBe('good');
        });
    });
});
