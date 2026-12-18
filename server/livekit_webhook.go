// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"errors"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/public"
	"github.com/mattermost/mattermost/server/public/model"

	"github.com/livekit/protocol/livekit"
)

// LiveKit participant lifecycle, driven by webhooks rather than the Calls
// WebSocket. See MM-69502.
//
// Two identifiers matter here and must not be confused:
//
//   - the identity is minted by us into the JWT (userID___sessionID) and is
//     stable across reconnects, so it is what we look a session row up by;
//   - the SID is assigned by LiveKit per connection and changes on every full
//     reconnect, so it acts as a generation stamp on the row.
//
// Webhooks are at-least-once and unordered, which is why participant_left only
// deletes a row when the SID still matches — see handleLiveKitParticipantLeft.

// handleLiveKitParticipantJoined confirms a human participant's session once
// LiveKit reports it connected. This is the point at which a session minted by
// the token endpoint becomes a real, announced participant.
func (p *Plugin) handleLiveKitParticipantJoined(event *livekit.WebhookEvent) {
	participant := event.GetParticipant()
	if participant == nil || participant.Kind == livekit.ParticipantInfo_SIP {
		return
	}

	channelID := event.GetRoom().GetName()
	if channelID == "" {
		p.LogError("handleLiveKitParticipantJoined: empty room name")
		return
	}

	sid := participant.Sid
	userID, sessionID, ok := parseLivekitIdentity(participant.Identity)
	if !ok {
		p.LogError("handleLiveKitParticipantJoined: unparseable identity",
			"channelID", channelID, "identity", participant.Identity)
		return
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitParticipantJoined: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}

	defer p.unlockCall(channelID)

	if state == nil || state.Call.EndAt > 0 {
		p.LogDebug("handleLiveKitParticipantJoined: no active call",
			"channelID", channelID, "sessionID", sessionID)
		return
	}

	now := time.Now().UnixMilli()
	session := state.sessions[sessionID]

	// Only the first confirmation of a session can trigger a phone dial. A
	// reconnect rebinds the SID and a duplicate is a no-op, so neither reaches it.
	firstConfirm := false

	switch {
	case session != nil && session.ConfirmedAt > 0 && session.SID == sid:
		// Duplicate delivery of an event we already applied.
		p.LogDebug("handleLiveKitParticipantJoined: already confirmed",
			"channelID", channelID, "sessionID", sessionID, "sid", sid)
		return

	case session != nil && session.ConfirmedAt > 0:
		// Full reconnect: same identity, new SID. Rebind the row to the new
		// incarnation so the stale participant_left cannot delete it, and do not
		// re-announce — as far as the channel is concerned nobody joined.
		p.LogDebug("handleLiveKitParticipantJoined: reconnect, rebinding SID",
			"channelID", channelID, "sessionID", sessionID, "oldSID", session.SID, "newSID", sid)

		if err := p.store.UpdateCallSessionSID(sessionID, sid); err != nil {
			p.LogError("handleLiveKitParticipantJoined: failed to update session SID",
				"channelID", channelID, "sessionID", sessionID, "err", err.Error())
			return
		}
		session.SID = sid
		return

	case session != nil:
		// Pending row created by the token endpoint: confirm it.
		if err := p.store.ConfirmCallSession(sessionID, sid, now); err != nil {
			p.LogError("handleLiveKitParticipantJoined: failed to confirm session",
				"channelID", channelID, "sessionID", sessionID, "err", err.Error())
			return
		}
		session.SID = sid
		session.ConfirmedAt = now
		firstConfirm = true

	default:
		// No row at all. Either the token endpoint's row was reaped, or the token
		// was minted against a call that has since been recreated. Create the row
		// so LiveKit stays the source of truth for who is in the room.
		p.LogDebug("handleLiveKitParticipantJoined: no session row, creating",
			"channelID", channelID, "sessionID", sessionID)

		session = &public.CallSession{
			ID:          sessionID,
			CallID:      state.Call.ID,
			UserID:      userID,
			JoinAt:      now,
			ConfirmedAt: now,
			SID:         sid,
		}
		if err := p.store.CreateCallSession(session); err != nil {
			p.LogError("handleLiveKitParticipantJoined: failed to create session",
				"channelID", channelID, "sessionID", sessionID, "err", err.Error())
			return
		}
		state.sessions[sessionID] = session
		firstConfirm = true
	}

	// The flag is consumed under the call lock, so concurrent deliveries can't
	// both dial.
	dialPhone := firstConfirm && state.Call.Props.DialSessionID == sessionID
	if dialPhone {
		state.Call.Props.DialSessionID = ""
	}

	// Participants feeds the call post's attendee list, so the bot is excluded
	// even though it holds a session — matching addUserSession.
	//
	// Audit attendance (RecordParticipantJoin) is recorded in addUserSession, the
	// chokepoint every user join path funnels through (WebSocket, REST token
	// endpoint, phone caller). Recording it here too would miss the WebSocket-only
	// join path and double-write on the normal path, so it deliberately lives there,
	// not here. The SIP (phone) callee is recorded in handleLiveKitSIPParticipantJoined.
	if !p.isBot(userID) {
		if state.Call.Props.Participants == nil {
			state.Call.Props.Participants = map[string]struct{}{}
		}
		state.Call.Props.Participants[userID] = struct{}{}
	}

	if newHostID := state.getHostID(p.getBotID()); newHostID != state.Call.GetHostID() {
		p.setCallHost(state, channelID, newHostID)
		p.publishWebSocketEvent(wsEventCallHostChanged, map[string]interface{}{
			"hostID":  newHostID,
			"call_id": state.Call.ID,
		}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
	}

	p.markCallDirtyOnFirstParticipant(state, channelID)

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("handleLiveKitParticipantJoined: failed to update call",
			"channelID", channelID, "err", err.Error())
	}

	if dialPhone {
		go p.dialPhoneCall(channelID, state.Call.ID, userID)
	}

	p.LogInfo("call session confirmed",
		"callID", state.Call.ID,
		"channelID", channelID,
		"sessionID", sessionID,
		"userID", userID,
		"sid", sid,
		"nodeID", p.nodeID,
		"sessionCount", len(state.sessions))

	p.publishWebSocketEvent(wsEventUserJoined, map[string]interface{}{
		"user_id":    userID,
		"session_id": sessionID,
	}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
}

// handleLiveKitParticipantLeft removes a human participant's session when
// LiveKit reports it disconnected.
//
// The SID guard is the load-bearing part. A full reconnect reuses the identity
// but gets a new SID, so LiveKit emits participant_left(old) and
// participant_joined(new) — unordered. If joined(new) lands first it rebinds the
// row's SID, and the later left(old) must then be recognised as stale and
// ignored, or it deletes a session the client is actively using. That is the
// webhook-side form of the MM-69509 orphan.
func (p *Plugin) handleLiveKitParticipantLeft(event *livekit.WebhookEvent) {
	participant := event.GetParticipant()
	if participant == nil || participant.Kind == livekit.ParticipantInfo_SIP {
		return
	}

	channelID := event.GetRoom().GetName()
	if channelID == "" {
		p.LogError("handleLiveKitParticipantLeft: empty room name")
		return
	}

	sid := participant.Sid
	userID, sessionID, ok := parseLivekitIdentity(participant.Identity)
	if !ok {
		p.LogError("handleLiveKitParticipantLeft: unparseable identity",
			"channelID", channelID, "identity", participant.Identity)
		return
	}

	p.removeParticipantSession(channelID, userID, sessionID, sid)
}

// removeParticipantSession is the shared leave path used by both
// handleLiveKitParticipantLeft and the reconciliation sweep (MM-69510). The
// caller supplies the SID it observed from the webhook or the DB snapshot; the
// SID guard inside the call lock ensures a concurrent reconnect that updated the
// row prevents the removal.
func (p *Plugin) removeParticipantSession(channelID, userID, sessionID, sid string) {
	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("removeParticipantSession: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil {
		p.LogDebug("removeParticipantSession: no active call",
			"channelID", channelID, "sessionID", sessionID)
		return
	}

	session := state.sessions[sessionID]
	if session == nil {
		p.LogDebug("removeParticipantSession: session not found (idempotent)",
			"channelID", channelID, "sessionID", sessionID)
		return
	}

	if session.SID != sid {
		p.LogDebug("removeParticipantSession: stale leave for superseded connection, ignoring",
			"channelID", channelID, "sessionID", sessionID, "eventSID", sid, "currentSID", session.SID)
		return
	}

	if err := p.store.DeleteCallSession(sessionID); err != nil {
		p.LogError("removeParticipantSession: failed to delete session",
			"channelID", channelID, "sessionID", sessionID, "err", err.Error())
		return
	}
	delete(state.sessions, sessionID)

	// Durable attendance timestamp for audit reporting. Synchronous and idempotent
	// (keeps the latest leave per user). A failed write is logged, not fatal: the
	// call-end backstop stamps a leave time for anyone still unrecorded.
	//
	// SIP (phone) callees are intentionally skipped here: their join is recorded in
	// handleLiveKitSIPParticipantJoined and their leave comes from the call-end
	// backstop (= call end time), since the server never observes the phone
	// answering, so dial-time -> call-end is the meaningful window we can report.
	if !p.isBot(userID) && !session.IsSIPParticipant {
		leaveAt := nowMillis()
		if err := p.store.RecordParticipantLeave(state.Call.ID, public.IdentityTypeUser, userID, leaveAt); err != nil {
			p.LogError("calls audit: failed to record participant leave",
				"callID", state.Call.ID, "userID", userID, "err", err.Error())
		}
		p.LogInfo("calls audit: participant left",
			"event", "participant_left",
			"callID", state.Call.ID,
			"channelID", channelID,
			"userID", userID,
			"leaveAt", time.UnixMilli(leaveAt).UTC().Format(time.RFC3339))
	}

	// A session that never confirmed was never announced, so there is nothing to
	// retract and nobody expecting a user_left for it.
	announced := session.ConfirmedAt > 0

	if state.Call.Props.ScreenSharingSessionID == sessionID {
		p.clearScreenSharingState(state, channelID, sessionID, userID)
	}

	if state.Call.BankVideo(sessionID, time.Now().Unix()) {
		if err := p.store.UpdateCall(&state.Call); err != nil {
			p.LogError("removeParticipantSession: failed to update call", "channelID", channelID, "err", err.Error())
		}
	}

	if state.Call.GetHostID() == userID && len(state.sessions) > 0 {
		if newHostID := state.getHostID(p.getBotID()); newHostID != userID {
			p.setCallHost(state, channelID, newHostID)
			p.publishWebSocketEvent(wsEventCallHostChanged, map[string]interface{}{
				"hostID":  newHostID,
				"call_id": state.Call.ID,
			}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
		}
	}

	p.LogInfo("call session left",
		"callID", state.Call.ID,
		"channelID", channelID,
		"sessionID", sessionID,
		"userID", userID,
		"nodeID", p.nodeID,
		"sessionCount", len(state.sessions))

	if announced {
		p.publishWebSocketEvent(wsEventUserLeft, map[string]interface{}{
			"user_id":    userID,
			"session_id": sessionID,
		}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
	}

	// Outbound phone calls live in the user<->bot DM channel and are 1:1, so a
	// lingering SIP leg has nobody to talk to once the last MM user goes. Hang up
	// the phone before deciding whether the call is over.
	if onlySIPParticipantsRemain(state.sessions) && p.isPhoneCallChannel(channelID) {
		p.LogInfo("removeParticipantSession: last human left phone call, hanging up SIP",
			"callID", state.Call.ID, "channelID", channelID)

		// Ask LiveKit whether the callee had answered before the room goes away.
		endReason := p.phoneCallerHangupReason(&state.Call, channelID)
		state.endReasonOverride = &endReason

		// livekitDeleteRoom is a network call; run it outside the call lock to
		// avoid blocking concurrent webhook handlers for up to its 5s timeout.
		go func() {
			if err := p.livekitDeleteRoom(channelID); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
				p.LogError("removeParticipantSession: failed to delete LiveKit room",
					"channelID", channelID, "err", err.Error())
			}
		}()
		for sid := range state.sessions {
			if err := p.store.DeleteCallSession(sid); err != nil {
				p.LogError("removeParticipantSession: failed to delete SIP session",
					"channelID", channelID, "sid", sid, "err", err.Error())
			}
			delete(state.sessions, sid)
		}
	}

	// For 1:1 DM user calls, delete the LiveKit room when only one human
	// participant remains: they have nobody to talk to. The resulting
	// participant_left (ROOM_DELETED) webhook will handle the final cleanup.
	if humanParticipantsRemain(state.sessions, p.getBotID()) {
		nHumans := 0
		for _, s := range state.sessions {
			if s.UserID != p.getBotID() {
				nHumans++
			}
		}
		if nHumans == 1 {
			channel, appErr := p.API.GetChannel(channelID)
			if appErr == nil && channel.Type == model.ChannelTypeDirect && !p.isPhoneCallChannelFromChannel(channel) {
				p.LogInfo("removeParticipantSession: last remote participant left DM call, ending room",
					"callID", state.Call.ID, "channelID", channelID)
				go func() {
					if err := p.livekitDeleteRoom(channelID); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
						p.LogError("removeParticipantSession: failed to delete DM LiveKit room",
							"channelID", channelID, "err", err.Error())
					}
				}()
			}
		}
	}

	// The call ends when no humans remain, not when no sessions remain. Recording
	// and transcribing bots hold sessions of their own; leaving the call alive for
	// them would keep it open indefinitely, so their jobs are stopped and the call
	// ends here.
	if !humanParticipantsRemain(state.sessions, p.getBotID()) {
		p.stopOngoingJobs(state, channelID)
		p.endEmptyCall(state, channelID, "last_human_left")
		return
	}

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("removeParticipantSession: failed to update call",
			"channelID", channelID, "err", err.Error())
	}
}

// handleLiveKitRoomFinished ends the call when LiveKit reports the room gone.
// This is the backstop for participant_left events we never received: the room
// cannot outlive its participants, so a finished room means the call is over.
func (p *Plugin) handleLiveKitRoomFinished(event *livekit.WebhookEvent) {
	channelID := event.GetRoom().GetName()
	if channelID == "" {
		p.LogError("handleLiveKitRoomFinished: empty room name")
		return
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitRoomFinished: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil || state.Call.EndAt > 0 {
		p.LogDebug("handleLiveKitRoomFinished: no active call", "channelID", channelID)
		return
	}

	p.LogInfo("handleLiveKitRoomFinished: ending call for finished room",
		"callID", state.Call.ID, "channelID", channelID, "sessionCount", len(state.sessions))

	// This is the backstop for participant_left events that never arrived, so it
	// is exactly the path where jobs have not been stopped yet. Do it before the
	// sessions go, while the job's bot session is still visible in state.
	p.stopOngoingJobs(state, channelID)

	// Record a leave for anyone still in the room: their individual
	// participant_left never arrived, which is why we're here. Synchronous writes;
	// endEmptyCall's backstop covers anyone this misses.
	roomFinishedAt := nowMillis()
	for _, sess := range state.sessions {
		if p.isBot(sess.UserID) || sess.IsSIPParticipant {
			continue
		}
		if err := p.store.RecordParticipantLeave(state.Call.ID, public.IdentityTypeUser, sess.UserID, roomFinishedAt); err != nil {
			p.LogError("calls audit: failed to record participant leave",
				"callID", state.Call.ID, "userID", sess.UserID, "err", err.Error())
		}
		p.LogInfo("calls audit: participant left",
			"event", "participant_left",
			"callID", state.Call.ID,
			"channelID", channelID,
			"userID", sess.UserID,
			"leaveAt", time.UnixMilli(roomFinishedAt).UTC().Format(time.RFC3339))
	}

	if _, err := p.store.DeleteCallsSessions(state.Call.ID); err != nil {
		p.LogError("handleLiveKitRoomFinished: failed to delete calls sessions",
			"channelID", channelID, "err", err.Error())
	}
	state.sessions = map[string]*public.CallSession{}

	p.endEmptyCall(state, channelID, "room_finished")
}

// endEmptyCall ends a call whose last session has gone, mirroring the WebSocket
// leave path so the call post, stats and channel-wide event stay consistent.
// Caller must hold the call lock.
func (p *Plugin) endEmptyCall(state *callState, channelID, reason string) {
	state.Call.BankAllVideo(time.Now().Unix())
	if state.Call.Props.ScreenStartAt > 0 {
		state.Call.Stats.ScreenDuration += secondsSinceTimestamp(state.Call.Props.ScreenStartAt)
	}

	// setCallEnded clears Props.Participants, so read it while it's still there.
	participants := mapKeys(state.Call.Props.Participants)
	endReason := p.resolveCallEndReason(state, participants, channelID)

	setCallEnded(&state.Call)

	// Completeness backstop: guarantee every attendee has a durable leave time and
	// every screen share a durable stop time.
	p.recordLeaveBackstop(&state.Call)
	p.recordScreenShareBackstop(&state.Call)

	// A DM/phone call may still have no-answer timers pending against it.
	p.cancelDMNoAnswerTimer(channelID)
	p.cancelSIPNoAnswerTimer(channelID)

	p.LogInfo("call ended",
		"callID", state.Call.ID,
		"channelID", channelID,
		"nodeID", p.nodeID,
		"reason", reason,
		"sessionCount", 0)
	p.logCallAttendance(&state.Call)

	p.publishCallEnd(channelID, state.Call.ID, endReason)

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("endEmptyCall: failed to update call", "channelID", channelID, "err", err.Error())
	}

	if _, err := p.updateCallPostEnded(state.Call.PostID, participants, endReason); err != nil {
		p.LogError("endEmptyCall: failed to update call post", "channelID", channelID, "err", err.Error())
	}
}

// Screen sharing, driven by LiveKit track events rather than a WebSocket
// message. The published track *is* the state, so there is no replacement
// message or participant attribute.
//
// The server mirrors it into Call.Props for two reasons, neither of which is
// telling clients who is sharing:
//
//   - hostScreenOff validates that the session a host asks to stop really is
//     the current sharer (host_controls.go), which needs server-side state;
//   - Stats.ScreenDuration is a persisted call stat, and the server has no
//     other way to know when a share started or ended.
//
// The user_screen_on/off broadcast below is transitional. In-call UI currently
// reads this state (expanded view and widget, seeded from the broadcast and
// from call_state), but should read LiveKit tracks directly instead — nothing
// outside a call consumes it. Once the client is track-driven, the broadcast
// and screen_sharing_session_id in CallStateClient both come out; the prop and
// the duration accounting stay. See MM-69502 PR 7.
//
// Camera tracks are tracked only for usage stats: Props.VideoStartAt records when
// each session's camera went live so Stats.VideoDuration can accumulate
// participant-seconds. Clients read camera state from LiveKit, not from here.

// handleLiveKitTrackPublished records a participant's screen share.
func (p *Plugin) handleLiveKitTrackPublished(event *livekit.WebhookEvent) {
	p.handleLiveKitCameraPublished(event)

	channelID, sessionID, userID, _, ok := p.trackEvent(event, livekit.TrackSource_SCREEN_SHARE, "handleLiveKitTrackPublished")
	if !ok {
		return
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitTrackPublished: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil || state.Call.EndAt > 0 {
		return
	}

	if state.Call.Props.ScreenSharingSessionID == sessionID {
		return
	}

	// Reject concurrent sharers: first publisher wins. The client checks LiveKit
	// track state before publishing, so a conflict means a race or a bypass. Keep
	// the existing sharer as authoritative and ask the losing publisher to stop.
	// The losing track remains live in LK until the client tears it down; clients
	// pick the lexicographically first sessionID when multiple are present.
	if state.Call.Props.ScreenSharingSessionID != "" {
		p.LogWarn("handleLiveKitTrackPublished: rejecting second screen sharer, keeping existing",
			"channelID", channelID, "existing", state.Call.Props.ScreenSharingSessionID, "rejected", sessionID)
		if err := p.livekitSendHostControl(channelID, composeLivekitIdentity(userID, sessionID), hostControlActionStopScreenshare); err != nil {
			p.LogError("handleLiveKitTrackPublished: failed to send stop screenshare to rejected publisher",
				"channelID", channelID, "sessionID", sessionID, "err", err.Error())
		}
		return
	}

	state.Call.Props.ScreenSharingSessionID = sessionID
	state.Call.Props.ScreenStartAt = time.Now().Unix()
	state.Call.Stats.HasUsedScreenShare = true

	// Durable screen-share segment for audit reporting. Synchronous and idempotent
	// (one row per callID+sessionID+startAt). A failed write is logged, not fatal:
	// the call-end backstop closes any segment left open. Bots never publish a
	// screen-share track, so no bot guard is needed here.
	screenStartAt := nowMillis()
	if err := p.store.RecordScreenShareStart(state.Call.ID, userID, sessionID, screenStartAt); err != nil {
		p.LogError("calls audit: failed to record screen share start",
			"callID", state.Call.ID, "userID", userID, "err", err.Error())
	}
	p.LogInfo("calls audit: screen share started",
		"event", "screen_share_started",
		"callID", state.Call.ID,
		"channelID", channelID,
		"userID", userID,
		"sessionID", sessionID,
		"startAt", time.UnixMilli(screenStartAt).UTC().Format(time.RFC3339))

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("handleLiveKitTrackPublished: failed to update call", "channelID", channelID, "err", err.Error())
		return
	}

	p.publishWebSocketEvent(wsEventUserScreenOn, map[string]interface{}{
		"userID":     userID,
		"session_id": sessionID,
	}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
}

// handleLiveKitTrackUnpublished clears a participant's screen share.
func (p *Plugin) handleLiveKitTrackUnpublished(event *livekit.WebhookEvent) {
	p.handleLiveKitCameraUnpublished(event)

	channelID, sessionID, userID, sid, ok := p.trackEvent(event, livekit.TrackSource_SCREEN_SHARE, "handleLiveKitTrackUnpublished")
	if !ok {
		return
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitTrackUnpublished: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil || state.Call.EndAt > 0 {
		return
	}

	// Ignore an unpublish for a sharer that has already been superseded; track
	// events are unordered, so a late one must not clear the current sharer.
	if state.Call.Props.ScreenSharingSessionID != sessionID {
		p.LogDebug("handleLiveKitTrackUnpublished: not the current sharer, ignoring",
			"channelID", channelID, "sessionID", sessionID, "current", state.Call.Props.ScreenSharingSessionID)
		return
	}

	// The session id survives a reconnect, so it alone does not identify the
	// connection. A participant who reconnects while sharing re-publishes under a
	// new SID, and the old connection's trailing track_unpublished would
	// otherwise clear a share that is still live — the same guard as
	// participant_left, for the same reason.
	//
	// Deliberately not applied to track_published: there, rejecting an event
	// because the row's SID has not been rebound yet would lose a real share,
	// whereas here a wrongly-ignored unpublish only leaves a stale sharer that
	// the reconciliation sweep corrects (MM-69510).
	if session := state.sessions[sessionID]; session != nil && session.SID != sid {
		p.LogDebug("handleLiveKitTrackUnpublished: stale unpublish from superseded connection, ignoring",
			"channelID", channelID, "sessionID", sessionID, "eventSID", sid, "currentSID", session.SID)
		return
	}

	p.clearScreenSharingState(state, channelID, sessionID, userID)

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("handleLiveKitTrackUnpublished: failed to update call", "channelID", channelID, "err", err.Error())
	}
}

// handleLiveKitCameraPublished marks the start of a session's camera video for
// the usage stats.
func (p *Plugin) handleLiveKitCameraPublished(event *livekit.WebhookEvent) {
	channelID, sessionID, _, _, ok := p.trackEvent(event, livekit.TrackSource_CAMERA, "handleLiveKitCameraPublished")
	if !ok {
		return
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitCameraPublished: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil || state.Call.EndAt > 0 {
		return
	}

	wasUsed := state.Call.Stats.HasUsedVideo
	if !state.Call.StartVideo(sessionID, time.Now().Unix()) && wasUsed {
		return
	}

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("handleLiveKitCameraPublished: failed to update call", "channelID", channelID, "err", err.Error())
	}
}

// handleLiveKitCameraUnpublished banks a session's camera interval into
// Stats.VideoDuration.
func (p *Plugin) handleLiveKitCameraUnpublished(event *livekit.WebhookEvent) {
	channelID, sessionID, _, sid, ok := p.trackEvent(event, livekit.TrackSource_CAMERA, "handleLiveKitCameraUnpublished")
	if !ok {
		return
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitCameraUnpublished: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil || state.Call.EndAt > 0 {
		return
	}

	// Same stale-connection guard as the screen share unpublish: a reconnect
	// republishes the camera under a new SID, and the old connection's trailing
	// unpublish must not close the new interval.
	if session := state.sessions[sessionID]; session != nil && session.SID != sid {
		return
	}

	if !state.Call.BankVideo(sessionID, time.Now().Unix()) {
		return
	}

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("handleLiveKitCameraUnpublished: failed to update call", "channelID", channelID, "err", err.Error())
	}
}

// clearScreenSharingState clears the sharing prop, banks the screen-share
// duration and tells observers. Caller must hold the call lock and is
// responsible for persisting the call.
func (p *Plugin) clearScreenSharingState(state *callState, channelID, sessionID, userID string) {
	if state.Call.Props.ScreenStartAt > 0 {
		state.Call.Stats.ScreenDuration += secondsSinceTimestamp(state.Call.Props.ScreenStartAt)
	}
	state.Call.Props.ScreenSharingSessionID = ""
	state.Call.Props.ScreenStartAt = 0

	// Close the durable screen-share segment for audit reporting. This is the single
	// chokepoint for a share ending (track unpublished, or the sharer leaving), so
	// it is where the stop is recorded. Synchronous and idempotent (only the open
	// segment is touched); a failed write is logged, not fatal, since the call-end
	// backstop closes any segment left open.
	stopAt := nowMillis()
	if err := p.store.RecordScreenShareStop(state.Call.ID, sessionID, stopAt); err != nil {
		p.LogError("calls audit: failed to record screen share stop",
			"callID", state.Call.ID, "sessionID", sessionID, "err", err.Error())
	}
	p.LogInfo("calls audit: screen share stopped",
		"event", "screen_share_stopped",
		"callID", state.Call.ID,
		"channelID", channelID,
		"userID", userID,
		"sessionID", sessionID,
		"stopAt", time.UnixMilli(stopAt).UTC().Format(time.RFC3339))

	p.publishWebSocketEvent(wsEventUserScreenOff, map[string]interface{}{
		"userID":     userID,
		"session_id": sessionID,
	}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
}

// trackEvent filters a track event down to tracks of the given source published
// by a human participant, returning the call and session it belongs to.
func (p *Plugin) trackEvent(event *livekit.WebhookEvent, source livekit.TrackSource, logPrefix string) (channelID, sessionID, userID, sid string, ok bool) {
	track := event.GetTrack()
	if track == nil {
		return "", "", "", "", false
	}

	// Every track source fires the same events. Screen shares and cameras are the
	// only ones the server tracks; ScreenShareAudio is ignored because it always
	// accompanies the video track, which is what we key the prop on.
	if track.Source != source {
		return "", "", "", "", false
	}

	participant := event.GetParticipant()
	if participant == nil || participant.Kind == livekit.ParticipantInfo_SIP {
		return "", "", "", "", false
	}

	channelID = event.GetRoom().GetName()
	if channelID == "" {
		p.LogError(logPrefix + ": empty room name")
		return "", "", "", "", false
	}

	userID, sessionID, parsed := parseLivekitIdentity(participant.Identity)
	if !parsed {
		p.LogError(logPrefix+": unparseable identity", "channelID", channelID, "identity", participant.Identity)
		return "", "", "", "", false
	}

	if p.isBot(userID) {
		return "", "", "", "", false
	}

	return channelID, sessionID, userID, participant.Sid, true
}
