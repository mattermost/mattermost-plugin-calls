// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {CommandArgs} from '@mattermost/types/integrations';
import {defineMessage} from 'react-intl';
import {displayGenericErrorModal, startCallRecording} from 'src/actions';
import {channelIDForCurrentCall, hostIDForCurrentCall, isFIPSEnabled} from 'src/selectors';

import slashCommandsHandler from './slash_commands';

jest.mock('src/actions', () => ({
    displayGenericErrorModal: jest.fn((title, message) => ({type: 'mock/displayGenericErrorModal', title, message})),
    hostEndCallForEveryone: jest.fn(),
    startCallRecording: jest.fn(),
    stopCallRecording: jest.fn(),
}));
jest.mock('src/selectors', () => ({
    channelIDForCurrentCall: jest.fn(() => ''),
    hostIDForCurrentCall: jest.fn(() => ''),
    isFIPSEnabled: jest.fn(() => false),
    isRecordingInCurrentCall: jest.fn(() => false),
}));

const mockedDisplayGenericErrorModal = displayGenericErrorModal as unknown as jest.Mock;

describe('slashCommandsHandler', () => {
    const args = {channel_id: 'channel-id', team_id: 'team-id'} as CommandArgs;

    const makeStore = () => ({
        dispatch: jest.fn(),
        getState: jest.fn(() => ({})),
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('recording start', () => {
        const startRecording = async (fips: boolean) => {
            (channelIDForCurrentCall as jest.Mock).mockReturnValue('channel-id');
            (hostIDForCurrentCall as jest.Mock).mockReturnValue('user-id');
            (isFIPSEnabled as jest.Mock).mockReturnValue(fips);

            const store = {
                dispatch: jest.fn(),
                getState: jest.fn(() => ({entities: {users: {currentUserId: 'user-id'}}})),
            };

            const res = await slashCommandsHandler(store as never, jest.fn(), jest.fn(), '/call recording start', args);
            return {res, store};
        };

        test('refuses in FIPS mode', async () => {
            const {res, store} = await startRecording(true);

            expect(res).toEqual({});
            expect(startCallRecording).not.toHaveBeenCalled();
            expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(
                defineMessage({defaultMessage: 'Unable to start recording'}),
                defineMessage({defaultMessage: 'Call recordings aren\'t available when Mattermost runs in FIPS mode.'}),
            );
            expect(store.dispatch).toHaveBeenCalledWith(mockedDisplayGenericErrorModal.mock.results[0].value);
        });

        test('starts the recording when not in FIPS mode', async () => {
            await startRecording(false);

            expect(startCallRecording).toHaveBeenCalledWith('channel-id');
            expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
        });
    });

    describe('dial', () => {
        it.each(['/call dial', '/call dial   '])('asks for a phone number when none is given (%p)', async (message) => {
            const store = makeStore();
            const joinCall = jest.fn();
            const dialPhoneNumber = jest.fn();

            const res = await slashCommandsHandler(store as never, joinCall, dialPhoneNumber, message, args);

            expect(res).toEqual({});
            expect(dialPhoneNumber).not.toHaveBeenCalled();
            expect(joinCall).not.toHaveBeenCalled();
            expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(
                defineMessage({defaultMessage: 'Unable to place phone call'}),
                defineMessage({defaultMessage: 'Enter a phone number to call'}),
            );
            expect(store.dispatch).toHaveBeenCalledWith(mockedDisplayGenericErrorModal.mock.results[0].value);
        });

        it.each([
            ['/call dial +15550100', '+15550100'],
            ['/call dial +1 555 0100', '+1 555 0100'],
            ['  /call   dial  +1   555 0100  ', '+1 555 0100'],
        ])('passes the number to dialPhoneNumber (%p)', async (message, expectedNumber) => {
            const store = makeStore();
            const joinCall = jest.fn();
            const dialPhoneNumber = jest.fn();

            const res = await slashCommandsHandler(store as never, joinCall, dialPhoneNumber, message, args);

            expect(res).toEqual({});
            expect(dialPhoneNumber).toHaveBeenCalledTimes(1);
            expect(dialPhoneNumber).toHaveBeenCalledWith(expectedNumber);
            expect(joinCall).not.toHaveBeenCalled();
            expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
            expect(store.dispatch).not.toHaveBeenCalled();
        });
    });
});
