// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"errors"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/batching"
	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	"github.com/mattermost/mattermost/server/public/model"
)

var errGroupCallsNotAllowed = fmt.Errorf("unlicensed servers only allow calls in DMs")

type session struct {
	userID         string
	channelID      string
	connID         string
	originalConnID string
	callID         string

	// to notify of websocket disconnect.
	wsCloseCh chan struct{}
	wsClosed  int32

	// to notify of session leaving a call.
	leaveCh chan struct{}
	left    int32

	// removed tracks whether the session was removed from state.
	removed int32
}

func newUserSession(userID, channelID, connID, callID string) *session {
	return &session{
		userID:         userID,
		channelID:      channelID,
		connID:         connID,
		originalConnID: connID,
		callID:         callID,
		wsCloseCh:      make(chan struct{}),
		leaveCh:        make(chan struct{}),
	}
}

// errStoreFailure marks an addUserSession failure that came from persistence
// rather than from a permission or limit check, so HTTP callers can map it to
// 500 instead of 403.
var errStoreFailure = errors.New("store failure")

func (p *Plugin) addUserSession(state *callState, callsEnabled *bool, userID, connID, channelID, jobID, authSessionID string, ct model.ChannelType) (retState *callState, retErr error) {
	defer func(start time.Time) {
		p.metrics.ObserveAppHandlersTime("addUserSession", time.Since(start).Seconds())
	}(time.Now())

	// We need to make sure to keep the state consistent in case of error since it can be shared
	// with other operations in the same batch. To do this we make a deep copy so that we can
	// return the original state in case of error.
	originalState := state
	state = state.Clone()
	defer func() {
		// In case of error we return the original, un-mutated state.
		if retErr != nil {
			retState = originalState
		}
	}()

	// If there is an ongoing call, we can let anyone join.
	if state == nil {
		if err := p.userCanStartOrJoin(userID, callsEnabled, ct); err != nil {
			if errors.Is(err, errGroupCallsNotAllowed) {
				T := p.getTranslationFunc("")
				// Sending a message for unsupported clients (e.g. older mobile apps).
				p.API.SendEphemeralPost(
					userID,
					&model.Post{
						UserId:    p.getBotID(),
						ChannelId: channelID,
						Message:   T("app.add_user_session.group_calls_not_allowed_error"),
					},
				)
			}
			return nil, err
		}
	}

	if state == nil {
		state = &callState{
			Call: public.Call{
				ID:        model.NewId(),
				CreateAt:  time.Now().UnixMilli(),
				StartAt:   time.Now().UnixMilli(),
				OwnerID:   userID,
				ChannelID: channelID,
				Props: public.CallProps{
					NodeID: p.nodeID,
				},
			},
			sessions: map[string]*public.CallSession{},
		}
	}

	if state.Call.EndAt > 0 {
		return nil, fmt.Errorf("call has ended")
	}

	if _, ok := state.sessions[connID]; ok {
		return nil, fmt.Errorf("session is already connected")
	}

	// Check for license limits -- needs to be done here to prevent a race condition
	if allowed, err := p.joinAllowed(state); !allowed {
		if err != nil {
			p.LogError("joinAllowed failed", "error", err.Error())
		}
		return nil, fmt.Errorf("user cannot join because of limits")
	}

	// When the bot joins the call it means a job (recording, transcription) is
	// starting.The actual start time is when the bot sends the status update through the API.
	if userID == p.getBotID() {
		if state.Recording == nil && state.Transcription == nil {
			return nil, fmt.Errorf("no job in progress")
		}

		if state.Recording != nil && state.Recording.ID == jobID && state.Recording.StartAt == 0 {
			p.LogDebug("bot joined, recording job is starting", "jobID", jobID)
			state.Recording.Props.BotConnID = connID

			if err := p.updateCallJob(channelID, state.Recording); err != nil {
				state.Recording.Props.BotConnID = ""
				return nil, fmt.Errorf("%w: failed to update call job: %w", errStoreFailure, err)
			}
		} else if state.Transcription != nil && state.Transcription.ID == jobID && state.Transcription.StartAt == 0 {
			p.LogDebug("bot joined, transcribing job is starting", "jobID", jobID)
			state.Transcription.Props.BotConnID = connID

			if state.LiveCaptions != nil && state.LiveCaptions.StartAt == 0 {
				p.LogDebug("bot joined, live captions job is starting", "jobID", state.LiveCaptions.ID, "trID", jobID)
				state.LiveCaptions.Props.BotConnID = connID
				if err := p.updateCallJob(channelID, state.LiveCaptions); err != nil {
					state.LiveCaptions.Props.BotConnID = ""
					return nil, fmt.Errorf("%w: failed to update call job: %w", errStoreFailure, err)
				}
			}

			if err := p.updateCallJob(channelID, state.Transcription); err != nil {
				state.Transcription.Props.BotConnID = ""
				return nil, fmt.Errorf("%w: failed to update call job: %w", errStoreFailure, err)
			}
		} else {
			// In this case we should fail to prevent the bot from joining
			// without consent.
			return nil, fmt.Errorf("job not in progress or already started")
		}
	}

	state.sessions[connID] = &public.CallSession{
		ID:            connID,
		CallID:        state.Call.ID,
		UserID:        userID,
		JoinAt:        time.Now().UnixMilli(),
		AuthSessionID: authSessionID,
	}

	if newHostID := state.getHostID(p.getBotID()); newHostID != state.Call.GetHostID() {
		p.setCallHost(state, channelID, newHostID)
		defer func() {
			if retErr == nil {
				p.publishWebSocketEvent(wsEventCallHostChanged, map[string]interface{}{
					"hostID":  newHostID,
					"call_id": state.Call.ID,
				}, &WebSocketBroadcast{
					ChannelID:           channelID,
					ReliableClusterSend: true,
					UserIDs:             getUserIDsFromSessions(state.sessions),
				})
			}
		}()
	}

	if state.Call.Props.Participants == nil {
		state.Call.Props.Participants = map[string]struct{}{}
	}

	if userID != p.getBotID() {
		state.Call.Props.Participants[userID] = struct{}{}
	}

	createdCall := len(state.sessions) == 1
	if createdCall {
		if err := p.store.CreateCall(&state.Call); err != nil {
			return nil, fmt.Errorf("%w: failed to create call: %w", errStoreFailure, err)
		}

		p.LogInfo("call created",
			"callID", state.Call.ID,
			"channelID", channelID,
			"userID", userID,
			"nodeID", p.nodeID)
	} else {
		if err := p.store.UpdateCall(&state.Call); err != nil {
			return nil, fmt.Errorf("%w: failed to update call: %w", errStoreFailure, err)
		}
	}
	if err := p.store.CreateCallSession(state.sessions[connID]); err != nil {
		return nil, fmt.Errorf("%w: failed to create call session: %w", errStoreFailure, err)
	}

	// Durable attendance timestamp for audit reporting. This is the chokepoint
	// every join path funnels through (WebSocket, REST token endpoint, phone), so
	// it is where join is recorded rather than in the LiveKit webhook. The write
	// is synchronous and treated like the session write above: an acknowledged
	// join always has a persisted first-join time, so a crash can't lose it. It is
	// idempotent (keeps the earliest join), so reconnects are safe. On failure we
	// roll back the session (and the call, if this join created it) so the join
	// fails cleanly rather than admitting an unrecorded participant.
	//
	// This path records Mattermost users (the human caller of an outbound phone
	// call reaches here too, and is a user). The SIP (phone) callee never flows
	// through addUserSession — its session is built directly in
	// handleLiveKitSIPParticipantJoined, which records the phone identity there.
	// Only bots are excluded here.
	if userID != p.getBotID() {
		joinAt := state.sessions[connID].JoinAt
		if err := p.store.RecordParticipantJoin(state.Call.ID, public.IdentityTypeUser, userID, joinAt); err != nil {
			p.rollbackSession(connID, state.Call.ID, createdCall)
			return nil, fmt.Errorf("%w: failed to record participant join: %w", errStoreFailure, err)
		}
		p.LogInfo("calls audit: participant joined",
			"event", "participant_joined",
			"callID", state.Call.ID,
			"channelID", channelID,
			"userID", userID,
			"joinAt", time.UnixMilli(joinAt).UTC().Format(time.RFC3339))
	}

	p.LogInfo("call session joined",
		"callID", state.Call.ID,
		"channelID", channelID,
		"sessionID", connID,
		"userID", userID,
		"nodeID", p.nodeID,
		"sessionCount", len(state.sessions))

	return state, nil
}

func (p *Plugin) userCanStartOrJoin(userID string, enabled *bool, channelType model.ChannelType) error {
	// (since v1) Calls can only be started/joined in DMs in unlicensed servers.
	// If calls are disabled, no-one can start or join.
	// If explicitly enabled, everyone can start or join.
	// If not explicitly enabled and default enabled, everyone can join or start
	// otherwise (not explicitly enabled and not default enabled), only sysadmins can start
	// TODO: look to see what logic we should lift to the joinCall fn

	if channelType != model.ChannelTypeDirect && !p.licenseChecker.GroupCallsAllowed() {
		return errGroupCallsNotAllowed
	}

	cfg := p.getConfiguration()

	explicitlyEnabled := enabled != nil && *enabled
	explicitlyDisabled := enabled != nil && !*enabled
	defaultEnabled := cfg.DefaultEnabled != nil && *cfg.DefaultEnabled

	if explicitlyDisabled {
		return fmt.Errorf("calls are disabled in the channel")
	}
	if explicitlyEnabled {
		return nil
	}
	if defaultEnabled {
		return nil
	}

	// must be !explicitlyEnabled and !defaultEnabled
	if p.API.HasPermissionTo(userID, model.PermissionManageSystem) {
		return nil
	}

	return fmt.Errorf("insufficient permissions")
}

// removeUserSession returns an emitAttendance closure (nil unless this removal
// ended the call) that writes the "call ended" audit line. The closure makes a
// network call to resolve the channel name, so the caller must run it after
// releasing the call lock.
func (p *Plugin) removeUserSession(state *callState, userID, originalConnID, connID, channelID string) (func(), error) {
	defer func(start time.Time) {
		p.metrics.ObserveAppHandlersTime("removeUserSession", time.Since(start).Seconds())
	}(time.Now())

	if state == nil {
		return func() {}, fmt.Errorf("call state is nil")
	}

	leavingSession, ok := state.sessions[originalConnID]
	if !ok {
		return func() {}, fmt.Errorf("session not found in call state")
	}

	if err := p.store.DeleteCallSession(originalConnID); err != nil {
		return func() {}, fmt.Errorf("failed to delete call session: %w", err)
	}
	delete(state.sessions, originalConnID)

	// Durable attendance timestamp for audit reporting. This is the WebSocket
	// leave path; the LiveKit webhook leave path records in removeParticipantSession.
	// The write is synchronous and idempotent (keeps the latest leave per user).
	// A failed write is logged, not fatal: the call-end backstop below stamps a
	// leave time for anyone still unrecorded, so no attendee is ever left without
	// one, and failing the leave here would risk a stuck session.
	//
	// SIP (phone) callees ARE in the audit: their join is recorded in
	// handleLiveKitSIPParticipantJoined. We deliberately skip their per-leave write
	// so their leave comes from the call-end backstop (= call end time). The server
	// never observes the phone call being answered, so dial-time -> call-end is the
	// meaningful window we can report; there's no distinct SIP "leave" moment worth
	// recording ahead of that. Matches removeParticipantSession.
	if userID != p.getBotID() && !leavingSession.IsSIPParticipant {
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

	p.LogInfo("call session left",
		"callID", state.Call.ID,
		"channelID", channelID,
		"sessionID", originalConnID,
		"userID", userID,
		"nodeID", p.nodeID,
		"sessionCount", len(state.sessions))

	// Check if leaving session was screen sharing.
	if state.Call.Props.ScreenSharingSessionID == originalConnID {
		state.Call.Props.ScreenSharingSessionID = ""
		if state.Call.Props.ScreenStartAt > 0 {
			state.Call.Stats.ScreenDuration += secondsSinceTimestamp(state.Call.Props.ScreenStartAt)
			state.Call.Props.ScreenStartAt = 0
		}
		p.LogDebug("removed session was sharing, sending screen off event", "userID", userID, "connID", connID, "originalConnID", originalConnID)
		p.publishWebSocketEvent(wsEventUserScreenOff, map[string]interface{}{}, &WebSocketBroadcast{
			ChannelID:           channelID,
			ReliableClusterSend: true,
			UserIDs:             getUserIDsFromSessions(state.sessions),
		})
	}

	// If the bot is the only user left in the call we automatically stop any
	// ongoing jobs.
	if state.onlyUserLeft(p.getBotID()) {
		p.stopOngoingJobs(state, channelID)
	}

	// If the bot leaves the call and recording has not been stopped it either means
	// something has failed or the max duration timeout triggered.
	if state.Recording != nil && state.Recording.EndAt == 0 && originalConnID == state.Recording.Props.BotConnID {
		p.LogDebug("recording bot left the call", "channelID", channelID, "jobID", state.Recording.Props.JobID, "botConnID", originalConnID)

		state.Recording.EndAt = time.Now().UnixMilli()
		if err := p.updateCallJob(channelID, state.Recording); err != nil {
			return func() {}, fmt.Errorf("failed to update call job: %w", err)
		}

		// Since MM-52346 we don't need to explicitly stop the recording here as
		// the bot leaving the call will implicitly terminate the recording process.
		if state.Transcription != nil && state.Transcription.EndAt == 0 {
			p.LogDebug("attempting to stop transcribing job", "channelID", channelID, "jobID", state.Transcription.Props.JobID)
			if err := p.stopTranscribingJob(state, channelID); err != nil {
				p.LogError("failed to stop transcription", "channelID", channelID, "err", err.Error())
			}
		}

		p.publishWebSocketEvent(wsEventCallJobState, map[string]interface{}{
			"callID":   channelID,
			"jobState": getClientStateFromCallJob(state.Recording).toMap(),
		}, &WebSocketBroadcast{
			ChannelID:           channelID,
			ReliableClusterSend: true,
			UserIDs:             getUserIDsFromSessions(state.sessions),
		})
	}

	if state.Transcription != nil && state.Transcription.EndAt == 0 && originalConnID == state.Transcription.Props.BotConnID {
		p.LogDebug("transcribing bot left the call", "channelID", channelID, "jobID", state.Transcription.Props.JobID, "botConnID", originalConnID)

		state.Transcription.EndAt = time.Now().UnixMilli()
		if err := p.updateCallJob(channelID, state.Transcription); err != nil {
			return func() {}, fmt.Errorf("failed to update call job: %w", err)
		}

		if state.Recording != nil && state.Recording.EndAt == 0 {
			p.LogDebug("attempting to stop recording job", "channelID", channelID, "jobID", state.Recording.Props.JobID)
			if _, _, err := p.stopRecordingJob(state, channelID); err != nil {
				p.LogError("failed to stop recording", "channelID", channelID, "err", err.Error())
			}
		}

		p.publishWebSocketEvent(wsEventCallJobState, map[string]interface{}{
			"callID":   channelID,
			"jobState": getClientStateFromCallJob(state.Transcription).toMap(),
		}, &WebSocketBroadcast{
			ChannelID:           channelID,
			ReliableClusterSend: true,
			UserIDs:             getUserIDsFromSessions(state.sessions),
		})

		if state.LiveCaptions != nil {
			p.publishWebSocketEvent(wsEventCallJobState, map[string]interface{}{
				"callID":   channelID,
				"jobState": getClientStateFromCallJob(state.LiveCaptions).toMap(),
			}, &WebSocketBroadcast{
				ChannelID:           channelID,
				ReliableClusterSend: true,
				UserIDs:             getUserIDsFromSessions(state.sessions),
			})
		}
	}

	if state.LiveCaptions != nil && state.LiveCaptions.EndAt == 0 && connID == state.LiveCaptions.Props.BotConnID {
		state.LiveCaptions.EndAt = time.Now().UnixMilli()
		if err := p.updateCallJob(channelID, state.LiveCaptions); err != nil {
			return func() {}, fmt.Errorf("failed to update call job: %w", err)
		}
	}

	p.publishWebSocketEvent(wsEventUserLeft, map[string]interface{}{
		"user_id":    userID,
		"session_id": originalConnID,
	}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})

	// Change host if needed
	if state.Call.GetHostID() == userID && len(state.sessions) > 0 {
		if newHostID := state.getHostID(p.getBotID()); newHostID != userID {
			p.setCallHost(state, channelID, newHostID)
			p.publishWebSocketEvent(wsEventCallHostChanged, map[string]interface{}{
				"hostID":  newHostID,
				"call_id": state.Call.ID,
			}, &WebSocketBroadcast{
				ChannelID:           channelID,
				ReliableClusterSend: true,
				UserIDs:             getUserIDsFromSessions(state.sessions),
			})
		}
	}

	// isPhoneCall is computed lazily by the SIP-teardown check below; the result
	// is cached so the DM auto-end check can reuse it without an extra DB lookup.
	isPhoneCall, isPhoneCallKnown := false, false

	// Outbound phone calls (bot-DM containers) are 1:1: once the last human
	// leaves, any lingering SIP participant has no one to talk to. Hang up the
	// phone by deleting the LiveKit room (which sends a SIP BYE) and drop the SIP
	// session(s), so the call ends below instead of orphaning the PSTN leg. The
	// resulting participant_left webhook finds the call already ended and no-ops.
	// The empty-sessions case handles deployments where LiveKit webhooks cannot
	// reach Mattermost (e.g. local dev against LiveKit Cloud): the SIP session is
	// never registered, but the room still exists and must be torn down explicitly.
	if onlySIPParticipantsRemain(state.sessions) || len(state.sessions) == 0 {
		isPhoneCall = p.isPhoneCallChannel(channelID)
		isPhoneCallKnown = true
		if isPhoneCall {
			p.LogInfo("removeUserSession: last human left phone call, hanging up SIP",
				"callID", state.Call.ID, "channelID", channelID)

			// Ask LiveKit whether the callee had answered before the room goes away.
			endReason := p.phoneCallerHangupReason(&state.Call, channelID)
			state.endReasonOverride = &endReason

			// livekitDeleteRoom is a network call; run it outside the call lock to
			// avoid blocking concurrent webhook handlers for up to its 5s timeout.
			go func() {
				if err := p.livekitDeleteRoom(channelID); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
					p.LogError("removeUserSession: failed to delete LiveKit room",
						"channelID", channelID, "err", err.Error())
				}
			}()

			for sid := range state.sessions {
				if err := p.store.DeleteCallSession(sid); err != nil {
					p.LogError("removeUserSession: failed to delete SIP session",
						"channelID", channelID, "sid", sid, "err", err.Error())
				}
				delete(state.sessions, sid)
			}
		}
	}

	// A DM call is between two people: once one of them is gone there is nobody for the other to
	// talk to, so end the call rather than leave them alone in it. Deleting the LiveKit room
	// disconnects the remaining participant, whose own removeUserSession then runs the branch
	// below and ends the call. Phone calls are excluded: they're bot DMs with their own teardown,
	// handled just above.
	remainingUsers := state.distinctNonBotUserIDs(p.getBotID())
	if _, leaverStillConnected := remainingUsers[userID]; len(remainingUsers) == 1 && !leaverStillConnected && userID != p.getBotID() {
		channel, appErr := p.API.GetChannel(channelID)
		if appErr != nil {
			p.LogError("failed to get channel for DM auto-end check", "err", appErr.Error(), "channelID", channelID)
		} else {
			if !isPhoneCallKnown {
				// Reuse the already-fetched channel to avoid a second GetChannel call.
				isPhoneCall = p.isPhoneCallChannelFromChannel(channel)
			}
			if channel.Type == model.ChannelTypeDirect && !isPhoneCall {
				p.LogInfo("DM auto-end: participant left, ending call",
					"callID", state.Call.ID, "channelID", channelID, "userID", userID)

				// endDMCallRoom is a network call; run it outside the call lock.
				go p.endDMCallRoom("removeUserSession", channelID)
			}
		}
	}

	// Call has ended. Default to a no-op so callers can always invoke the result
	// without a nil check; it is replaced below only when the call actually ends.
	emitAttendance := func() {}
	if len(state.sessions) == 0 {
		if state.Call.Props.ScreenStartAt > 0 {
			state.Call.Stats.ScreenDuration += secondsSinceTimestamp(state.Call.Props.ScreenStartAt)
		}

		// setCallEnded clears Props.Participants, so read it while it's still there.
		participants := mapKeys(state.Call.Props.Participants)

		setCallEnded(&state.Call)

		// Completeness backstop: guarantee every attendee has a durable leave time
		// and every screen share a durable stop time.
		p.recordLeaveBackstop(&state.Call)
		p.recordScreenShareBackstop(&state.Call)

		p.cancelDMNoAnswerTimer(channelID)

		endReason := p.resolveCallEndReason(state, participants, channelID)

		p.LogInfo("call ended",
			"callID", state.Call.ID,
			"channelID", channelID,
			"nodeID", p.nodeID,
			"reason", "last_left",
			"sessionCount", 0)
		// Gather the attendance line under the lock; the caller writes it after unlock.
		emitAttendance = p.collectCallAttendance(&state.Call)

		p.publishCallEnd(channelID, state.Call.ID, endReason)

		defer func() {
			_, err := p.updateCallPostEnded(state.Call.PostID, participants, endReason)
			if err != nil {
				p.LogError("failed to update call post ended", "err", err.Error(), "channelID", channelID)
			}
		}()
	}

	if err := p.store.UpdateCall(&state.Call); err != nil {
		return func() {}, fmt.Errorf("failed to update call: %w", err)
	}

	return emitAttendance, nil
}

// JoinAllowed returns true if the user is allowed to join the call, taking into
// account license and configuration limits
func (p *Plugin) joinAllowed(state *callState) (bool, error) {
	// Rules are:
	// Cloud Starter: channels, dm/gm: limited to cfg.cloudStarterMaxParticipantsDefault
	// On-prem, Cloud Professional & Cloud Enterprise (incl. trial): DMs 1-1, GMs and Channel calls
	// limited to cfg.cloudPaidMaxParticipantsDefault people.
	// This is set in the override defaults, so MaxCallParticipants will be accurate for the current license.
	if cfg := p.getConfiguration(); cfg != nil && cfg.MaxCallParticipants != nil &&
		*cfg.MaxCallParticipants != 0 && len(state.sessions) >= *cfg.MaxCallParticipants {
		return false, nil
	}
	return true, nil
}

func (p *Plugin) removeSession(us *session) error {
	// The flow to remove a session is a bit complex as it can trigger from many
	// (concurrent) places:
	// - Client leaving the call (proper WS disconnect).
	// - Client disconnecting (RTC connection closed).
	// - RTC side detecting a disconnection (network failure).
	// - Any of the above events coming from a different app node in a HA cluster.
	// Using an atomic helps to avoid logging errors for benign cases.
	if !atomic.CompareAndSwapInt32(&us.removed, 0, 1) {
		p.LogDebug("session was already removed", "userID", us.userID, "connID", us.connID, "originalConnID", us.originalConnID)
		return nil
	}

	sessionsCount, err := p.store.GetCallSessionsCount(us.callID, db.GetCallSessionOpts{})
	if err != nil {
		p.LogError("failed to get call sessions count", "callID", us.callID, "err", err.Error())
	}

	// Returns an emitAttendance closure (nil unless the call ended) that the
	// caller must run after releasing the call lock.
	removeSessionFromCall := func(state *callState) func() {
		p.LogDebug("removing session from state", "userID", us.userID, "connID", us.connID, "originalConnID", us.originalConnID)

		p.mut.Lock()
		delete(p.sessions, us.connID)

		channelID := us.channelID
		callID := us.callID

		// If all locally stored sessions for the call have been removed, we should stop any associated batcher.
		if !p.hasSessionsForCall(callID) {
			p.LogDebug("no more local sessions for this call", "channelID", channelID, "callID", callID)

			if batcher := p.addSessionsBatchers[channelID]; batcher != nil && batcher.Empty() {
				p.LogDebug("stopping addSessionsBatcher for call", "channelID", channelID, "callID", callID)
				p.addSessionsBatchers[channelID] = nil
				delete(p.addSessionsBatchers, channelID)
				// stop needs to happen asynchronously since this method is executed as part of a batch.
				go func() {
					batcher.Stop()
					p.LogDebug("stopped addSessionsBatcher for call", "channelID", channelID, "callID", callID)
				}()
			}

			if batcher := p.removeSessionsBatchers[channelID]; batcher != nil && batcher.Empty() {
				p.LogDebug("stopping removeSessionsBatcher for call", "channelID", channelID, "callID", callID)
				p.removeSessionsBatchers[channelID] = nil
				delete(p.removeSessionsBatchers, channelID)
				// stop needs to happen asynchronously since this method is executed as part of a batch.
				go func() {
					batcher.Stop()
					p.LogDebug("stopped removeSessionsBatcher for call", "channelID", channelID, "callID", callID)
				}()
			}
		}
		p.mut.Unlock()

		emit, err := p.removeUserSession(state, us.userID, us.originalConnID, us.connID, us.channelID)
		if err != nil {
			p.LogError("failed to remove user session ", "originalConnID", us.originalConnID, "err", err.Error())
		}
		return emit
	}

	p.mut.Lock()
	batcher := p.removeSessionsBatchers[us.channelID]
	shouldBatch := batcher != nil || sessionsCount >= minMembersCountForBatching
	if shouldBatch {
		defer p.mut.Unlock()
		p.LogDebug("will batch sessions leaving operations",
			"channelID", us.channelID,
			"sessionsCount", sessionsCount,
			"threshold", minMembersCountForBatching,
		)
		var err error
		if batcher == nil {
			p.LogDebug("creating new removeSessionsBatcher for call", "channelID", us.channelID, "batchMaxSize", sessionsCount)

			batcher, err = newBatcher(batching.Config{
				Interval: joinLeaveBatchingInterval,
				Size:     sessionsCount,
				PreRunCb: func(ctx batching.Context) error {
					p.LogDebug("performing removeSessionFromCall batch", "channelID", us.channelID, "batchSize", ctx[batching.ContextBatchSizeKey])

					state, err := p.lockCallReturnState(us.channelID)
					if err != nil {
						return fmt.Errorf("failed to lock call: %w", err)
					}
					ctx["callState"] = state

					return nil
				},
				PostRunCb: func(ctx batching.Context) error {
					p.unlockCall(us.channelID)
					// Write any audit lines gathered during the batch now that the
					// call lock is released, keeping their channel lookups off it.
					if emits, ok := ctx["emitAttendance"].([]func()); ok {
						for _, emit := range emits {
							emit()
						}
					}
					return nil
				},
			})
			if err != nil {
				return fmt.Errorf("failed to create batcher: %w", err)
			}
			p.removeSessionsBatchers[us.channelID] = batcher
			batcher.Start()
		}

		err = batcher.Push(func(ctx batching.Context) {
			// Defer the audit line to PostRunCb, which runs after the call lock is
			// released; the channel lookup must not happen under the lock.
			emit := removeSessionFromCall(ctx["callState"].(*callState))
			emits, _ := ctx["emitAttendance"].([]func())
			ctx["emitAttendance"] = append(emits, emit)
		})
		if err != nil {
			return fmt.Errorf("failed to push to batcher: %w", err)
		}

		return nil
	}

	// Non-batching case
	p.mut.Unlock()

	p.LogDebug("no need to batch sessions leaving operations",
		"channelID", us.channelID,
		"sessionsCount", sessionsCount,
		"threshold", minMembersCountForBatching,
	)

	state, err := p.lockCallReturnState(us.channelID)
	if err != nil {
		return fmt.Errorf("failed to lock call: %w", err)
	}
	emit := removeSessionFromCall(state)
	p.unlockCall(us.channelID)
	emit()

	return nil
}

// getSessionByOriginalID retrieves a session by its original connection ID
// which is also the session ID matching the RTC connection.
func (p *Plugin) getSessionByOriginalID(sessionID string) *session {
	p.mut.RLock()
	defer p.mut.RUnlock()

	// We first try to see if the session is mapped by its original ID since
	// it's more efficient and the most probable case.
	us := p.sessions[sessionID]
	if us != nil {
		return us
	}

	// If we can't find one, we resort to looping through all the sessions to
	// check against the originalConnID field. This would be necessary only if
	// the session reconnected throughout the call with a new ws connection ID.
	for _, s := range p.sessions {
		if s.originalConnID == sessionID {
			return s
		}
	}

	return nil
}

func (p *Plugin) hasSessionsForCall(callID string) bool {
	for _, s := range p.sessions {
		if s.callID == callID {
			return true
		}
	}
	return false
}

// stopOngoingJobs stops any recording or transcription in progress. Called when
// the last human leaves a call: the bots have nobody left to record, so their
// jobs are stopped rather than left running against an empty room.
func (p *Plugin) stopOngoingJobs(state *callState, channelID string) {
	if state.Recording == nil && state.Transcription == nil {
		return
	}

	p.LogDebug("all users left call with job(s) in progress, stopping", "channelID", channelID)

	if state.Recording != nil {
		p.LogDebug("stopping ongoing recording", "jobID", state.Recording.Props.JobID, "botConnID", state.Recording.Props.BotConnID)
		if err := p.getJobService().StopJob(channelID, state.Recording.ID, p.getBotID(), state.Recording.Props.BotConnID); err != nil {
			p.LogError("failed to stop recording job", "error", err.Error(),
				"channelID", channelID,
				"jobID", state.Recording.Props.JobID,
				"botConnID", state.Recording.Props.BotConnID)
		}
	}

	if state.Transcription != nil {
		p.LogDebug("stopping ongoing transcription", "jobID", state.Transcription.Props.JobID, "botConnID", state.Transcription.Props.BotConnID)
		if err := p.getJobService().StopJob(channelID, state.Transcription.ID, p.getBotID(), state.Transcription.Props.BotConnID); err != nil {
			p.LogError("failed to stop transcribing job", "error", err.Error(),
				"channelID", channelID,
				"jobID", state.Transcription.Props.JobID,
				"botConnID", state.Transcription.Props.BotConnID)
		}
	}
}

// announceCallStarted performs the side effects owed to a brand new call: the
// call-started post, the DM ringing deadline and the channel-wide call_start
// broadcast. Split out of handleJoin so the HTTP join path
// (handleCreateLiveKitSession) performs them too — without this a call started
// over HTTP has no post, no banner for observers and no ringing.
//
// The caller must hold the channel lock and have already created the call.
func (p *Plugin) announceCallStarted(state *callState, userID, channelID, title, threadID string, channelType model.ChannelType) {
	// In TestMode (DefaultEnabled=false) a sysadmin is the only one who can get
	// this far, so tell them why nobody else can.
	if cfg := p.getConfiguration(); cfg.DefaultEnabled != nil && !*cfg.DefaultEnabled &&
		p.API.HasPermissionTo(userID, model.PermissionManageSystem) {
		p.API.SendEphemeralPost(
			userID,
			&model.Post{
				UserId:    p.getBotID(),
				ChannelId: channelID,
				Message:   "Currently calls are not enabled for non-admin users. You can change the setting through the system console",
			},
		)
	}

	postID, threadID, err := p.createCallStartedPost(state, userID, channelID, title, threadID, channelType)
	if err != nil {
		p.LogError(err.Error())
	}

	state.Call.PostID = postID
	state.Call.ThreadID = threadID
	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError(err.Error())
	}

	// A DM call rings, so it needs a deadline: if nobody picks up we cancel it rather than
	// leave the caller listening to a call that will never be answered.
	if p.isDMCallChannel(channelType, channelID) {
		p.startDMNoAnswerTimer(channelID, state.Call.ID)
	}

	payload := map[string]interface{}{
		"id":        state.Call.ID,
		"channelID": channelID,
		"start_at":  state.Call.StartAt,
		"thread_id": threadID,
		"post_id":   postID,
		"owner_id":  state.Call.OwnerID,
		"host_id":   state.Call.GetHostID(),
	}
	for k, v := range phoneCallFields(state.Call.Props) {
		payload[k] = v
	}
	p.publishWebSocketEvent(wsEventCallStart, payload, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
}

// cancelDMNoAnswerTimerIfAnswered clears the DM ringing deadline once a second
// person is in the call, which is what "answered" means for a DM.
//
// Checked on every join, not just the second one, so a reconnect or a second
// device can't leave a stale timer running. Pending sessions count: a client
// that has minted a session is committed to joining, so the caller should stop
// hearing ringback then rather than a webhook round trip later.
//
// The caller must hold the channel lock.
func (p *Plugin) cancelDMNoAnswerTimerIfAnswered(state *callState, userID, channelID string, channelType model.ChannelType) {
	if !p.isBot(userID) && p.isDMCallChannel(channelType, channelID) &&
		len(state.distinctNonBotUserIDs(p.getBotID())) >= 2 {
		p.cancelDMNoAnswerTimer(channelID)
	}
}

// rollbackSession undoes the persistence side-effects of a failed join attempt:
// it deletes the session row, and if this join created the call row (createdCall),
// deletes that too. Nothing was announced, so this is a plain delete rather than
// the call-ended path.
func (p *Plugin) rollbackSession(sessionID, callID string, createdCall bool) {
	if err := p.store.DeleteCallSession(sessionID); err != nil {
		p.LogError("rollbackSession: failed to delete call session", "err", err.Error(), "sessionID", sessionID)
	}
	if createdCall {
		if err := p.store.DeleteCall(callID); err != nil {
			p.LogError("rollbackSession: failed to delete call", "err", err.Error(), "callID", callID)
		}
	}
}

// callEndReason reports what the call post should say happened when the last
// participant leaves. A DM call that only ever had the caller in it was never
// answered, so hanging up cancelled it rather than ended it.
//
// participants must be read before setCallEnded, which clears Props.Participants.
func (p *Plugin) callEndReason(participants []string, channelID string) callEndReason {
	if len(participants) != 1 {
		return callEndReasonNormal
	}

	channel, appErr := p.API.GetChannel(channelID)
	if appErr != nil {
		p.LogError("failed to get channel for call end reason", "err", appErr.Error(), "channelID", channelID)
		return callEndReasonNormal
	}
	if p.isDMCallChannel(channel.Type, channelID) {
		return callEndReasonCanceledByCaller
	}

	return callEndReasonNormal
}
