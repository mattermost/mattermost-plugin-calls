// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"fmt"
	"sync"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/pkg/errors"
)

var (
	ErrNoCallOngoing = errors.New("no call ongoing")
	ErrNoPermissions = errors.New("no permissions")
	ErrNotInCall     = errors.New("requested session or user is not in the call")
	ErrNotAllowed    = errors.New("not allowed")
	ErrCallMismatch  = errors.New("call is not the active call in the channel")
)

func (p *Plugin) changeHost(requesterID, channelID, newHostID string) error {
	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		return fmt.Errorf("failed to lock call: %w", err)
	}
	defer p.unlockCall(channelID)

	if state == nil {
		return ErrNoCallOngoing
	}

	if requesterID != state.Call.GetHostID() {
		if isAdmin := p.API.HasPermissionTo(requesterID, model.PermissionManageSystem); !isAdmin {
			return ErrNoPermissions
		}
	}

	if newHostID == p.getBotID() {
		return errors.Wrap(ErrNotAllowed, "cannot assign the bot to be host")
	}

	if state.Call.GetHostID() == newHostID {
		// Host is same, but do we need to host lock?
		if state.Call.Props.HostLockedUserID == "" {
			state.Call.Props.HostLockedUserID = newHostID
			if err := p.store.UpdateCall(&state.Call); err != nil {
				return fmt.Errorf("failed to update call: %w", err)
			}
		}
		return nil
	}

	if !state.isUserConfirmedInCall(newHostID) {
		return ErrNotInCall
	}

	p.setCallHost(state, channelID, newHostID)
	state.Call.Props.HostLockedUserID = newHostID

	if err := p.store.UpdateCall(&state.Call); err != nil {
		return fmt.Errorf("failed to update call: %w", err)
	}

	p.publishWebSocketEvent(wsEventCallHostChanged, map[string]interface{}{
		"hostID":  newHostID,
		"call_id": state.Call.ID,
	}, &WebSocketBroadcast{
		ChannelID:           channelID,
		ReliableClusterSend: true,
		UserIDs:             getUserIDsFromSessions(state.sessions),
	})

	return nil
}

func (p *Plugin) hostMuteParticipant(requesterID, channelID, sessionID string) error {
	state, err := p.getCallState(channelID, false)
	if err != nil {
		return err
	}

	if state == nil {
		return ErrNoCallOngoing
	}

	if requesterID != state.Call.GetHostID() {
		if isAdmin := p.API.HasPermissionTo(requesterID, model.PermissionManageSystem); !isAdmin {
			return ErrNoPermissions
		}
	}

	ust, ok := state.sessions[sessionID]
	if !ok {
		return ErrNotInCall
	}

	// NB: there is no server-side mute state to gate on. Under LiveKit (v2) mute
	// lives in the track state (the vestigial session.Unmuted was removed in
	// MM-69116). livekitMuteParticipant is idempotent — it no-ops if the
	// participant has no unmuted mic track.
	//
	// No plugin WebSocket event is needed: MutePublishedTrack causes LiveKit to
	// send a RemoteMute signal over the participant's own signaling connection,
	// which the livekit-client SDK handles by calling pub.mute() locally — the
	// same effect as the WS-driven path, without the extra round-trip.
	if err := p.livekitMuteParticipant(channelID, livekitIdentity(ust, sessionID)); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
		p.LogError("hostMuteParticipant: failed to mute participant via LiveKit",
			"channelID", channelID, "sessionID", sessionID, "err", err.Error())
	}

	return nil
}

func (p *Plugin) hostMuteAllParticipants(requesterID, channelID string) error {
	state, err := p.getCallState(channelID, false)
	if err != nil {
		return err
	}

	if state == nil {
		return ErrNoCallOngoing
	}

	if requesterID != state.Call.GetHostID() {
		if isAdmin := p.API.HasPermissionTo(requesterID, model.PermissionManageSystem); !isAdmin {
			return ErrNoPermissions
		}
	}

	// Mute every participant except the host/requester. There is no server-side
	// mute state to gate on: under LiveKit (v2) mute lives in the track state
	// (the vestigial session.Unmuted was removed in MM-69116).
	// livekitMuteParticipant is idempotent, so muting an already-muted
	// participant is a harmless no-op.
	//
	// Calls are issued concurrently: each livekitMuteParticipant makes two
	// blocking RPCs (GetParticipant + MutePublishedTrack), so sequential
	// execution scales linearly with participant count (~400ms/participant).
	// No plugin WebSocket event is needed: MutePublishedTrack causes LiveKit to
	// deliver a RemoteMute signal to each participant's own signaling connection,
	// which the livekit-client SDK handles by muting the local track directly.
	var wg sync.WaitGroup
	for id, s := range state.sessions {
		if s.UserID == requesterID {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := p.livekitMuteParticipant(channelID, livekitIdentity(s, id)); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
				p.LogError("hostMuteAllParticipants: failed to mute participant via LiveKit",
					"channelID", channelID, "sessionID", id, "err", err.Error())
			}
		}()
	}
	wg.Wait()

	return nil
}

func (p *Plugin) hostSwitchOffParticipantScreen(requesterID, channelID, sessionID string) error {
	state, err := p.getCallState(channelID, false)
	if err != nil {
		return err
	}

	if state == nil {
		return ErrNoCallOngoing
	}

	if requesterID != state.Call.GetHostID() {
		if isAdmin := p.API.HasPermissionTo(requesterID, model.PermissionManageSystem); !isAdmin {
			return ErrNoPermissions
		}
	}

	if state.Props.ScreenSharingSessionID != sessionID {
		return nil
	}

	ust, ok := state.sessions[sessionID]
	if !ok {
		return ErrNotInCall
	}

	p.publishWebSocketEvent(wsEventHostScreenOff, map[string]interface{}{
		"channel_id": channelID,
		"session_id": sessionID,
	}, &WebSocketBroadcast{UserID: ust.UserID, ReliableClusterSend: true})

	// Also ask over LiveKit, which is the only path standalone will have left
	// once it drops the Calls WebSocket. Unlike the other host controls this
	// cannot be enforced server-side: muting the track would leave the capture
	// running and the browser's sharing indicator lit while nobody receives
	// anything, so the client has to tear it down. Once it does, the
	// track_unpublished webhook clears the call's screen-sharing state.
	//
	// A client that handles both stops sharing twice, which is a no-op. The
	// failure is logged rather than returned because the WebSocket event above
	// is still the working path for every client today; this must become the
	// returned error when that event is removed (MM-69502 PR 7).
	if err := p.livekitSendHostControl(channelID,
		livekitIdentity(ust, sessionID),
		hostControlActionStopScreenshare); err != nil {
		p.LogError("failed to send stop screenshare host control",
			"channelID", channelID, "sessionID", sessionID, "err", err.Error())
	}

	return nil
}

func (p *Plugin) hostLowerParticipantHand(requesterID, channelID, sessionID string) error {
	state, err := p.getCallState(channelID, false)
	if err != nil {
		return err
	}

	if state == nil {
		return ErrNoCallOngoing
	}

	if requesterID != state.Call.GetHostID() {
		if isAdmin := p.API.HasPermissionTo(requesterID, model.PermissionManageSystem); !isAdmin {
			return ErrNoPermissions
		}
	}

	ust, ok := state.sessions[sessionID]
	if !ok {
		return ErrNotInCall
	}

	// NB: there is no server-side raised-hand state to gate on. Under LiveKit
	// (v2) the hand is a participant attribute the client owns (the vestigial
	// session.RaisedHand was removed in MM-69116). Clearing an already-empty
	// attribute is a harmless no-op.
	//
	// Clear the raised-hand attribute directly on the LiveKit server. This is the
	// authoritative path: it propagates to every participant via
	// ParticipantAttributesChanged. The WS event below still goes to the target
	// client to surface the "host lowered your hand" notice (and acts as a fallback
	// when LiveKit is not configured).
	if err := p.livekitLowerParticipantHand(channelID, livekitIdentity(ust, sessionID)); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
		p.LogError("hostLowerParticipantHand: failed to lower hand via LiveKit",
			"channelID", channelID, "sessionID", sessionID, "err", err.Error())
	}

	p.publishWebSocketEvent(wsEventHostLowerHand, map[string]interface{}{
		"call_id":    state.Call.ID,
		"channel_id": channelID,
		"session_id": sessionID,
		"host_id":    requesterID,
	}, &WebSocketBroadcast{UserID: ust.UserID, ReliableClusterSend: true})

	return nil
}

func (p *Plugin) hostRemoveParticipant(requesterID, channelID, sessionID string) error {
	state, err := p.getCallState(channelID, false)
	if err != nil {
		return err
	}

	if state == nil {
		return ErrNoCallOngoing
	}

	if requesterID != state.Call.GetHostID() {
		if isAdmin := p.API.HasPermissionTo(requesterID, model.PermissionManageSystem); !isAdmin {
			return ErrNoPermissions
		}
	}

	ust, ok := state.sessions[sessionID]
	if !ok {
		return ErrNotInCall
	}

	// Here we purposely broadcast to all the connected participants in order
	// to show the "User was removed from the call" notice.
	p.publishWebSocketEvent(wsEventHostRemoved, map[string]interface{}{
		"call_id":    state.Call.ID,
		"channel_id": channelID,
		"session_id": sessionID,
		"user_id":    ust.UserID,
	}, &WebSocketBroadcast{
		ChannelID:           channelID,
		ReliableClusterSend: true,
		UserIDs:             getUserIDsFromSessions(state.sessions),
	})

	go func() {
		// Wait a few seconds for the client to end their session cleanly. If they don't (like for an
		// older mobile client) then forcibly remove them via the LiveKit Server API.
		time.Sleep(3 * time.Second)

		state, err := p.getCallState(channelID, false)
		if err != nil {
			p.LogError("hostRemoveParticipant: failed to get call state", "err", err.Error())
		}

		if state == nil {
			return
		}

		ust, ok := state.sessions[sessionID]
		if !ok {
			return
		}

		if err := p.livekitRemoveParticipant(channelID, livekitIdentity(ust, sessionID)); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
			p.LogError("hostRemoveParticipant: failed to remove participant via LiveKit",
				"channelID", channelID, "sessionID", sessionID, "err", err.Error())
		}
	}()

	return nil
}

// hostEnd ends the active call in channelID. A non-empty callID restricts it to
// that call, so a late request for a call that has already ended can't end a
// newer one in the same channel.
func (p *Plugin) hostEnd(requesterID, channelID, callID string) error {
	_, err := p.hostEndCall(requesterID, channelID, callID)
	return err
}

// hostEndCall is hostEnd that also reports whether the LiveKit room was
// deleted. A failed room deletion is logged and the call state is cleaned up
// anyway, so callers that need to know participants may still be connected
// (e.g. end-all) can't rely on the error alone.
func (p *Plugin) hostEndCall(requesterID, channelID, callID string) (roomDeleted bool, err error) {
	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		return false, fmt.Errorf("failed to lock call: %w", err)
	}
	defer p.unlockCall(channelID)

	if state == nil {
		return false, ErrNoCallOngoing
	}

	if callID != "" && callID != state.Call.ID {
		return false, ErrCallMismatch
	}

	if requesterID != state.Call.GetHostID() {
		if isAdmin := p.API.HasPermissionTo(requesterID, model.PermissionManageSystem); !isAdmin {
			return false, ErrNoPermissions
		}
	}

	sessionCount := len(state.sessions)

	p.cancelDMNoAnswerTimer(channelID)
	p.cancelSIPNoAnswerTimer(channelID)

	// A phone caller hanging up ends the call through here. Ask LiveKit whether
	// the callee had answered before the room goes away, so the card can say
	// canceled rather than ended.
	endReason := p.phoneCallerHangupReason(&state.Call, channelID)

	// Destroy the LiveKit room. This forcibly disconnects every connected
	// participant; each client's LiveKit SDK fires RoomEvent.Disconnected
	// (reason=ROOM_DELETED), driving in-call UI teardown independently of
	// plugin-WebSocket delivery.
	roomDeleted = true
	if err := p.livekitDeleteRoom(channelID); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
		roomDeleted = false
		p.LogError("hostEnd: failed to delete LiveKit room",
			"channelID", channelID, "err", err.Error())
	}

	p.LogInfo("host ended call",
		"callID", state.Call.ID,
		"channelID", channelID,
		"requesterID", requesterID,
		"nodeID", p.nodeID,
		"sessionCount", sessionCount,
		"roomDeleted", roomDeleted)

	// Notify the whole channel that the call has ended so bystander UI
	// (toast, sidebar icon) clears immediately. In-call clients also receive
	// this event, but their widget teardown is driven by LiveKit.
	p.publishCallEnd(channelID, state.Call.ID, endReason)

	if err := p.cleanCallState(&state.Call, "host_end", endReason); err != nil {
		return roomDeleted, fmt.Errorf("failed to clean call state: %w", err)
	}

	return roomDeleted, nil
}
