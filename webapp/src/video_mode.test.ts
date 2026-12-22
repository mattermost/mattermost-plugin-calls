// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';

import {isVideoMode} from './video_mode';

const channelOfType = (type: string) => ({id: 'channel-id', type} as Channel);

describe('isVideoMode', () => {
    const base = {
        dmVideoEnabled: false,
        multiPartyVideoEnabled: false,
        isPhoneCall: false,
        clientConnecting: false,
        canPublishCamera: true,
    };

    test.each([
        ['a DM with DM video on', {channel: channelOfType('D'), dmVideoEnabled: true}, true],
        ['a DM with only multi-party video on', {channel: channelOfType('D'), multiPartyVideoEnabled: true}, false],
        ['a group message with multi-party video on', {channel: channelOfType('G'), multiPartyVideoEnabled: true}, true],
        ['a public channel with multi-party video on', {channel: channelOfType('O'), multiPartyVideoEnabled: true}, true],
        ['a private channel with multi-party video on', {channel: channelOfType('P'), multiPartyVideoEnabled: true}, true],
        ['a group message with only DM video on', {channel: channelOfType('G'), dmVideoEnabled: true}, false],
        ['a public channel with only DM video on', {channel: channelOfType('O'), dmVideoEnabled: true}, false],
        ['a phone call in a DM', {channel: channelOfType('D'), dmVideoEnabled: true, isPhoneCall: true}, false],
        ['no channel', {dmVideoEnabled: true, multiPartyVideoEnabled: true}, false],
        ['a group message where the camera may not be published', {channel: channelOfType('G'), multiPartyVideoEnabled: true, canPublishCamera: false}, false],
        ['a group message while connecting', {channel: channelOfType('G'), multiPartyVideoEnabled: true, canPublishCamera: false, clientConnecting: true}, true],
    ])('in %s', (_, overrides, expected) => {
        expect(isVideoMode({...base, ...overrides})).toBe(expected);
    });
});
