// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {CallAlertStatesDefault} from 'src/types/types';

import {withAlerts} from './call_alerts';

describe('withAlerts', () => {
    const alerts = {
        ...CallAlertStatesDefault,
        missingAudioInput: {active: true, show: true},
        audioInputDeviceFallback: {active: true, show: true, args: {deviceLabel: 'Headset'}},
    };

    test('keeps the alerts it does not patch', () => {
        const next = withAlerts(alerts, {audioOutputDeviceFallback: {active: true, show: true}});

        expect(next.missingAudioInput).toEqual({active: true, show: true});
        expect(next.audioInputDeviceFallback).toEqual({active: true, show: true, args: {deviceLabel: 'Headset'}});
        expect(next.audioOutputDeviceFallback).toEqual({active: true, show: true});
    });

    test('keeps the fields of an alert that the patch leaves out', () => {
        const next = withAlerts(alerts, {audioInputDeviceFallback: {show: false}});

        expect(next.audioInputDeviceFallback).toEqual({active: true, show: false, args: {deviceLabel: 'Headset'}});
    });

    test('patches several alerts at once', () => {
        const next = withAlerts(alerts, {
            missingAudioInput: {active: false, show: false},
            cameraFailed: {active: true, show: true},
        });

        expect(next.missingAudioInput).toEqual({active: false, show: false});
        expect(next.cameraFailed).toEqual({active: true, show: true});
    });

    test('does not change the alerts it is given', () => {
        const before = JSON.parse(JSON.stringify(alerts));

        withAlerts(alerts, {missingAudioInput: {show: false}, cameraFailed: {active: true, show: true}});

        expect(alerts).toEqual(before);
    });
});
