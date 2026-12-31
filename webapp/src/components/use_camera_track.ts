// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useEffect, useState} from 'react';
import {CameraState, type CameraTrack} from 'src/clients/call';
import {getCallsClient} from 'src/utils';

const CAMERA_OFF: CameraTrack = {state: CameraState.Off, track: null};

const readCameraTrack = (sessionID: string): CameraTrack => getCallsClient()?.getCameraTrack(sessionID) ?? CAMERA_OFF;

const keepIfSame = (next: CameraTrack) => (prev: CameraTrack) =>
    (prev.state === next.state && prev.track === next.track ? prev : next);

/** Follows one session's camera from the call client, and keeps it received while mounted. Redux only knows whether a camera is on,
 * not when its track goes from loading to ready, so this watches the session's camera on the client directly.
 */
export function useCameraTrack(sessionID: string): CameraTrack {
    const [cameraTrack, setCameraTrack] = useState<CameraTrack>(() => readCameraTrack(sessionID));

    useEffect(() => {
        const client = getCallsClient();

        // Watching can change the camera's state, so it comes before the read.
        const releaseCamera = client?.watchCamera(sessionID, () => setCameraTrack(keepIfSame(readCameraTrack(sessionID))));

        // Covers a new sessionID and any change between the first render and subscribing.
        setCameraTrack(keepIfSame(readCameraTrack(sessionID)));

        if (!releaseCamera) {
            return undefined;
        }

        // The client lives in the opener, so closing a popped-out window, which runs no cleanups, would
        // otherwise leave its cameras received and watched for the rest of the call.
        window.addEventListener('pagehide', releaseCamera);

        return () => {
            window.removeEventListener('pagehide', releaseCamera);
            releaseCamera();
        };
    }, [sessionID]);

    return cameraTrack;
}
