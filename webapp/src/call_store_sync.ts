// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {CallJobState, EmojiData} from '@mattermost/calls-common/lib/types';
import {joinUser, leaveUser, loadCallState} from 'src/actions';
import CallClient, {CALL_EVENT, CameraState, CONNECTION_QUALITY} from 'src/clients/call';
import type {ScreenSharingSession} from 'src/clients/call/types';
import {applyCallHostChanged} from 'src/host_change';
import {trackSIPCallStatus} from 'src/phone_call';
import {applyScreenSharingChanged} from 'src/screen_sharing';
import {getCallIDForChannel} from 'src/selectors';
import {trackFeaturedSpeaker} from 'src/speaking/track_featured_speaker';
import {trackSpeaking} from 'src/speaking/track_speaking';
import {userCameraChanged} from 'src/state/camera_on_ids/actions';
import {localSessionReconnected, localSessionReconnecting, sessionConnectionQualityChanged} from 'src/state/connection_quality/actions';
import {featuredSpeakerChanged} from 'src/state/featured_speaker/actions';
import {userLoweredHand, userMuted, userRaisedHand, userUnmuted} from 'src/state/session/actions';
import {sessionsInCalls} from 'src/state/session/selectors';
import {sessionStartedSpeaking, sessionStoppedSpeaking} from 'src/state/speaking_ids/actions';
import {speakingIdsInChannel} from 'src/state/speaking_ids/selectors';
import {Store} from 'src/types/mattermost-webapp';
import {PhoneCallState} from 'src/types/types';
import {applyCallJobState, dispatchCaption, dispatchReaction} from 'src/websocket_handlers';

export type CallStoreSyncOptions = {

    // Read when each event arrives. Defaults to the client being synced.
    getClient?: () => CallClient | undefined;

    // Participants, hands, reactions, host, screen sharing and connection quality.
    roomState?: boolean;
    captions?: boolean;

    // The join snapshot, recording and caption jobs, and the phone leg.
    callState?: boolean;
};

type Handler<A extends unknown[]> = (...args: A) => void;

/**
 * Mirrors a call client's events into a Redux store. Mute and camera changes always sync;
 * the options turn off groups a window gets from elsewhere. Returns a function that stops syncing.
 */
export function syncCallClientToStore(client: CallClient, store: Pick<Store, 'dispatch' | 'getState'>, {
    getClient = () => client,
    roomState = true,
    captions = true,
    callState = true,
}: CallStoreSyncOptions = {}): () => void {
    const unsubscribers: Array<() => void> = [];
    const listen = <A extends unknown[]>(event: string, handler: Handler<A>) => {
        client.on(event, handler);
        unsubscribers.push(() => client.off(event, handler));
    };
    const channelID = () => getClient()?.channelID ?? '';

    listen(CALL_EVENT.MUTE, (session: string, userID: string) => {
        store.dispatch(userMuted(channelID(), session, userID));
    });
    listen(CALL_EVENT.UNMUTE, (session: string, userID: string) => {
        store.dispatch(userUnmuted(channelID(), session, userID));
    });
    listen(CALL_EVENT.CAMERA_CHANGED, (session: string, userID: string, cameraState: CameraState) => {
        store.dispatch(userCameraChanged(channelID(), session, userID, cameraState));
    });

    if (roomState) {
        // Each window runs its own trackers on its own store, so a newly opened popout starts with nobody
        // speaking and can briefly disagree with the main window until LiveKit's lists line them up.
        const isUnmuted = (session: string) => Boolean(sessionsInCalls(store.getState())[channelID()]?.[session]?.unmuted);
        const featured = trackFeaturedSpeaker({
            canFeature: isUnmuted,
            speakingIDs: () => speakingIdsInChannel(store.getState(), channelID()),
            onChange: (session) => store.dispatch(featuredSpeakerChanged(channelID(), session)),
        });
        const speaking = trackSpeaking({
            isMuted: (session) => !isUnmuted(session),
            onStart: (session) => {
                store.dispatch(sessionStartedSpeaking(channelID(), session));
                featured.speakingChanged();
            },
            onStop: (session) => {
                store.dispatch(sessionStoppedSpeaking(channelID(), session));
                featured.speakingChanged();
            },
        });
        unsubscribers.push(speaking.stop, featured.stop);

        // A timer left running would fire into the next call, since channelID() follows the client that replaces this one.
        listen(CALL_EVENT.DISCONNECTED, () => {
            speaking.stop();
            featured.stop();
        });

        // The featured speaker sees the new order before anyone in it starts speaking, so it picks from it.
        let lastHeard: string[] = [];
        listen(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, (sessionIDs: string[]) => {
            lastHeard = sessionIDs;
            featured.heard(sessionIDs);
            speaking.heard(sessionIDs);
        });

        // LiveKit can hear someone before this store knows they unmuted, as in a popout that is still loading the call.
        listen(CALL_EVENT.UNMUTE, () => speaking.heard(lastHeard));

        // The store ends speaking on mute and leave itself; the trackers only have to catch up.
        listen(CALL_EVENT.MUTE, (session: string) => {
            speaking.forget(session);
            featured.speakingChanged();
        });
        listen(CALL_EVENT.USER_JOINED, (session: string, userID: string, isFromInitialSync?: boolean) => {
            store.dispatch(joinUser(channelID(), userID, session, Boolean(isFromInitialSync)));
        });
        listen(CALL_EVENT.USER_LEFT, (session: string, userID: string) => {
            speaking.forget(session);
            store.dispatch(leaveUser(channelID(), userID, session));
            featured.left(session);
        });
        listen(CALL_EVENT.RAISE_HAND, (session: string, userID: string, raisedHandTimestamp: number) => {
            store.dispatch(userRaisedHand(channelID(), session, userID, raisedHandTimestamp));
        });
        listen(CALL_EVENT.LOWER_HAND, (session: string, userID: string) => {
            store.dispatch(userLoweredHand(channelID(), session, userID));
        });
        listen(CALL_EVENT.REACTION, (session: string, userID: string, emoji: EmojiData, timestamp: number) => {
            dispatchReaction(store, channelID(), {user_id: userID, session_id: session, emoji, timestamp});
        });

        // Host and job state arrive over LiveKit room metadata. Observers still get them over
        // the main WebSocket, which is why the server publishes both.
        listen(CALL_EVENT.HOST_CHANGED, (hostID: string) => {
            const callChannelID = channelID();
            applyCallHostChanged(store, callChannelID, hostID, getCallIDForChannel(store.getState(), callChannelID));
        });
        listen(CALL_EVENT.SCREEN_SHARING_CHANGED, (session: ScreenSharingSession | null) => {
            applyScreenSharingChanged(store, channelID(), session);
        });

        const localSessionID = () => getClient()?.getSessionID() ?? '';
        let reconnecting = false;
        listen(CALL_EVENT.QUALITY_CHANGED, (quality: CONNECTION_QUALITY) => {
            // LiveKit can report quality while resuming, before RECONNECTED; our session stays reconnecting until then.
            if (reconnecting) {
                return;
            }

            // Only RECONNECTING means our own session is reconnecting; Lost quality on a live room is just a poor connection.
            const localQuality = quality === CONNECTION_QUALITY.Lost ? CONNECTION_QUALITY.Poor : quality;
            store.dispatch(sessionConnectionQualityChanged(channelID(), localSessionID(), localQuality));
        });
        listen(CALL_EVENT.REMOTE_QUALITY_CHANGED, (session: string, _userID: string, quality: CONNECTION_QUALITY) => {
            store.dispatch(sessionConnectionQualityChanged(channelID(), session, quality));
        });
        listen(CALL_EVENT.RECONNECTING, () => {
            reconnecting = true;
            store.dispatch(localSessionReconnecting(channelID(), localSessionID()));
        });
        listen(CALL_EVENT.RECONNECTED, () => {
            reconnecting = false;
            store.dispatch(localSessionReconnected(channelID(), localSessionID()));
        });
    }

    if (captions) {
        listen(CALL_EVENT.CAPTION, (session: string, userID: string, text: string) => {
            dispatchCaption(store, channelID(), userID, session, text);
        });
    }

    if (callState) {
        // The snapshot returned by the join request.
        listen(CALL_EVENT.CALL_STATE, (state: PhoneCallState) => {
            store.dispatch(loadCallState(channelID(), state));
        });

        // Keyed on the channel ID, matching the callID the server sends on the call_job_state broadcast.
        listen(CALL_EVENT.JOB_STATE, (jobState: CallJobState) => {
            applyCallJobState(store, channelID(), jobState);
        });
        unsubscribers.push(trackSIPCallStatus(store, client));
    }

    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
}
