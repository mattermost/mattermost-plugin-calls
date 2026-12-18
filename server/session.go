// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"errors"
	"fmt"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/public"

	"github.com/mattermost/mattermost/server/public/model"
)

var errGroupCallsNotAllowed = fmt.Errorf("unlicensed servers only allow calls in DMs")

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
		// Log the friendly channel name once, keyed by call ID, so the "call
		// ended" attendance line needs no channel lookup under the call lock.
		p.logCallStarted(&state.Call)
	} else {
		if err := p.store.UpdateCall(&state.Call); err != nil {
			return nil, fmt.Errorf("%w: failed to update call: %w", errStoreFailure, err)
		}
	}
	if err := p.store.CreateCallSession(state.sessions[connID]); err != nil {
		// Don't roll back the session row: on a primary key conflict it belongs to
		// another live join. Only undo the call row this attempt created.
		if createdCall {
			if delErr := p.store.DeleteCall(state.Call.ID); delErr != nil {
				p.LogError("failed to delete call after session create failure", "err", delErr.Error(), "callID", state.Call.ID)
			}
		}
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
// broadcast. Without these a call started over HTTP
// (handleCreateLiveKitSession) has no post, no banner for observers and no
// ringing.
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
