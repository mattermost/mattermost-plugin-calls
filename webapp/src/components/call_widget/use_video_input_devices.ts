// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useEffect, useRef, useState} from 'react';
import CallClient, {CALL_EVENT} from 'src/clients/call';
import {logErr} from 'src/log';
import {getCallsClient} from 'src/utils';

// Labels and IDs stay hidden until camera access is granted, so the list reloads when the camera turns on.
// While the camera is on, the checked camera is the one in use, so it can't disagree with the capture.
export function useVideoInputDevices(cameraOn: boolean) {
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    const [selectedDeviceId, setSelectedDeviceId] = useState<string>();
    const latestLoadRef = useRef(0);

    // Read through refs: the devicechange and client listeners outlive the render that added them.
    const devicesRef = useRef(devices);
    devicesRef.current = devices;
    const cameraOnRef = useRef(cameraOn);
    cameraOnRef.current = cameraOn;

    const pickSelected = (list: MediaDeviceInfo[]) =>
        (cameraOnRef.current ? getCallsClient()?.getActiveVideoInputDeviceId() : undefined) ?? CallClient.getSelectedVideoInputDeviceId(list);

    const loadDevices = async () => {
        const loadID = ++latestLoadRef.current;
        let loaded: MediaDeviceInfo[];
        try {
            loaded = await CallClient.getLocalVideoDevices();
        } catch (err) {
            logErr('failed to get video devices', err);
            return;
        }

        if (loadID !== latestLoadRef.current) {
            return;
        }
        setDevices(loaded);
        setSelectedDeviceId(pickSelected(loaded));
    };

    useEffect(() => {
        loadDevices();
    }, [cameraOn]);

    useEffect(() => {
        navigator.mediaDevices?.addEventListener('devicechange', loadDevices);
        return () => {
            navigator.mediaDevices?.removeEventListener('devicechange', loadDevices);
        };
    }, []);

    useEffect(() => {
        const client = getCallsClient();
        if (!client) {
            return undefined;
        }

        const onCameraDeviceChanged = () => setSelectedDeviceId(pickSelected(devicesRef.current));
        client.on(CALL_EVENT.CAMERA_DEVICE_CHANGED, onCameraDeviceChanged);
        return () => {
            client.off(CALL_EVENT.CAMERA_DEVICE_CHANGED, onCameraDeviceChanged);
        };
    }, []);

    const selectDevice = async (device: MediaDeviceInfo) => {
        await getCallsClient()?.setVideoInputDevice(device);
        setSelectedDeviceId(pickSelected(devices));
    };

    return {devices, selectedDeviceId, selectDevice};
}
