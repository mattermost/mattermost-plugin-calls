// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {AnyAction} from 'redux';
import {ADD_INCOMING_CALL, CALL_REC_PROMPT_DISMISSED, CALL_RECORDING_STATE, CLIENT_CONNECTING, REMOVE_INCOMING_CALL} from 'src/action_types';
import {localSessionClose, unInitialized} from 'src/state/session/actions';

import reducer from './reducers';

type State = ReturnType<typeof reducer>;

const channelID = 'dm-channel-id';
const callID = 'call-id';
const startAt = 1700000000000;

const apply = (...actions: AnyAction[]): State =>
    actions.reduce((state: State | undefined, action) => reducer(state, action), undefined) as State;

const incomingCall = (cID: string, cAllID: string) => ({
    type: ADD_INCOMING_CALL,
    data: {callID: cAllID, channelID: cID, callerID: 'caller-id', startAt, type: 'D'},
});

const removeIncomingCall = (cAllID: string) => ({
    type: REMOVE_INCOMING_CALL,
    data: {callID: cAllID},
});

describe('incomingCalls', () => {
    it('should add and remove incoming call notifications', () => {
        const state = apply(incomingCall(channelID, callID));

        expect(state.incomingCalls).toHaveLength(1);
        expect(state.incomingCalls[0].callID).toBe(callID);

        const state2 = apply(incomingCall(channelID, callID), removeIncomingCall(callID));

        expect(state2.incomingCalls).toHaveLength(0);
    });

    it('should clear all incoming call notifications on uninitialize', () => {
        const state = apply(
            incomingCall(channelID, callID),
            incomingCall('other-channel-id', 'other-call-id'),
            unInitialized(),
        );

        expect(state.incomingCalls).toHaveLength(0);
    });
});

describe('clientConnectingChannelID', () => {
    const connecting = (data: boolean, cID?: string) => ({type: CLIENT_CONNECTING, data, channelID: cID, phase: 'starting'});

    test('records the channel this client is connecting to', () => {
        expect(apply(connecting(true, channelID)).clientConnectingChannelID).toBe(channelID);
    });

    test('is empty while connecting to a call whose channel is not known yet', () => {
        expect(apply(connecting(true)).clientConnectingChannelID).toBe('');
    });

    test('clears once connecting ends', () => {
        expect(apply(connecting(true, channelID), connecting(false)).clientConnectingChannelID).toBe('');
    });

    test('clears on uninitialize', () => {
        expect(apply(connecting(true, channelID), unInitialized()).clientConnectingChannelID).toBe('');
    });
});

describe('clientConnectingPhase', () => {
    const connecting = (data: boolean, phase?: 'starting' | 'joining') => ({type: CLIENT_CONNECTING, data, channelID, phase});

    test('records whether connecting began by starting or joining', () => {
        expect(apply(connecting(true, 'joining')).clientConnectingPhase).toBe('joining');
        expect(apply(connecting(true, 'starting')).clientConnectingPhase).toBe('starting');
    });

    test('keeps the first phase until connecting ends, so a call this client starts does not turn into a join', () => {
        expect(apply(connecting(true, 'starting'), connecting(true, 'joining')).clientConnectingPhase).toBe('starting');
    });

    test('clears once connecting ends', () => {
        expect(apply(connecting(true, 'joining'), connecting(false)).clientConnectingPhase).toBe('');
    });

    test('clears on uninitialize', () => {
        expect(apply(connecting(true, 'joining'), unInitialized()).clientConnectingPhase).toBe('');
    });
});

describe('recordings', () => {
    const recordingState = (cID: string) => ({
        type: CALL_RECORDING_STATE,
        data: {callID: cID, jobState: {init_at: 1, start_at: 2, end_at: 0}},
    });

    it('drops the recording of the channel whose local session closed', () => {
        const state = apply(
            recordingState(channelID),
            recordingState('other-channel-id'),
            localSessionClose(channelID),
        );

        expect(state.recordings[channelID]).toBeUndefined();
        expect(state.recordings['other-channel-id']).toEqual({init_at: 1, start_at: 2, end_at: 0});
    });

    const jobState = (fields: Record<string, unknown>) => ({
        type: CALL_RECORDING_STATE,
        data: {callID: channelID, jobState: {type: 'recording', ...fields}},
    });

    test('keeps a failed start failed when an older update for the same job arrives late', () => {
        const state = apply(
            jobState({init_at: 1, start_at: 0, end_at: 0, err: ''}),
            jobState({init_at: 1, start_at: 0, end_at: 5, err: 'failed to start recording job', error_at: 100}),

            // A room metadata snapshot taken before the failure, which leaves out the empty err.
            jobState({init_at: 1, start_at: 0, end_at: 0}),
        );

        expect(state.recordings[channelID]).toMatchObject({end_at: 5, err: 'failed to start recording job', error_at: 100});
    });

    test('keeps a started recording started when an older update for the same job arrives late', () => {
        const state = apply(
            jobState({init_at: 1, start_at: 3, end_at: 0}),
            jobState({init_at: 1, start_at: 0, end_at: 0}),
        );

        expect(state.recordings[channelID]).toMatchObject({start_at: 3, end_at: 0});
    });

    test('keeps a dismissed failure dismissed when the same job arrives again', () => {
        const state = apply(
            jobState({init_at: 1, start_at: 0, end_at: 5, err: 'boom', error_at: 100}),
            {type: CALL_REC_PROMPT_DISMISSED, data: {callID: channelID, dismissedAt: 150}},

            // The room metadata repeats the job on every change, such as a host change, and each
            // delivery is stamped with a new error_at.
            jobState({init_at: 1, start_at: 0, end_at: 5, err: 'boom', error_at: 200}),
        );

        expect(state.recordings[channelID]).toMatchObject({error_at: 100, prompt_dismissed_at: 150});
    });

    test('shows a new job\'s failure even when it has the same message as a dismissed one', () => {
        const state = apply(
            jobState({init_at: 1, start_at: 0, end_at: 5, err: 'boom', error_at: 100}),
            {type: CALL_REC_PROMPT_DISMISSED, data: {callID: channelID, dismissedAt: 150}},

            // The room metadata leaves out an empty err.
            jobState({init_at: 10, start_at: 0, end_at: 0}),
            jobState({init_at: 10, start_at: 0, end_at: 0, err: ''}),
            jobState({init_at: 10, start_at: 0, end_at: 15, err: 'boom', error_at: 200}),
        );

        expect(state.recordings[channelID]).toMatchObject({init_at: 10, end_at: 15, err: 'boom', error_at: 200, prompt_dismissed_at: 150});
    });

    test('shows each refused start, even with the same message as a dismissed one', () => {
        // A start the server refuses never becomes a job, so the client records it with no init_at.
        const refused = (errorAt: number) => jobState({init_at: 0, start_at: 0, end_at: 0, err: 'Job service is not initialized', error_at: errorAt});
        const state = apply(
            refused(100),
            {type: CALL_REC_PROMPT_DISMISSED, data: {callID: channelID, dismissedAt: 150}},
            refused(200),
        );

        expect(state.recordings[channelID]).toMatchObject({err: 'Job service is not initialized', error_at: 200, prompt_dismissed_at: 150});
    });

    test('does not carry the previous job\'s error into a new one', () => {
        const state = apply(
            jobState({init_at: 1, start_at: 0, end_at: 5, err: 'boom', error_at: 100}),
            jobState({init_at: 10, start_at: 0, end_at: 0}),
        );

        expect(state.recordings[channelID]).not.toHaveProperty('err');
        expect(state.recordings[channelID]).not.toHaveProperty('error_at');
    });

    test('clears the previous call\'s recording when a new call starts', () => {
        const state = apply(
            jobState({init_at: 1, start_at: 0, end_at: 5, err: 'boom', error_at: 100}),
            {type: CALL_REC_PROMPT_DISMISSED, data: {callID: channelID, dismissedAt: 150}},
            {type: CALL_RECORDING_STATE, data: {callID: channelID, jobState: null}},
        );

        expect(state.recordings[channelID]).toBeUndefined();
    });

    test('replaces a failed job with a new one', () => {
        const state = apply(
            jobState({init_at: 1, start_at: 0, end_at: 5, err: 'boom', error_at: 100}),
            jobState({init_at: 10, start_at: 0, end_at: 0, err: ''}),
        );

        expect(state.recordings[channelID]).toMatchObject({init_at: 10, start_at: 0, end_at: 0, err: ''});
    });
});
