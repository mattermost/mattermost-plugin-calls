// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"errors"
	"fmt"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/public"
)

type callState struct {
	public.Call
	sessions      map[string]*public.CallSession
	Recording     *public.CallJob
	Transcription *public.CallJob
	LiveCaptions  *public.CallJob

	// endReasonOverride is set by the phone-call teardown paths once they know whether the callee
	// had answered, so the final call post can say canceled rather than ended. Zero means no override.
	endReasonOverride *callEndReason
}

// Clone performs a deep copy of the call state.
func (cs *callState) Clone() *callState {
	if cs == nil {
		return nil
	}

	csCopy := new(callState)

	csCopy.Call = cs.Call

	if cs.Participants != nil {
		csCopy.Participants = make([]string, len(cs.Call.Participants))
		copy(csCopy.Call.Participants, cs.Call.Participants)
	}

	// Props
	if cs.Props.Hosts != nil {
		csCopy.Props.Hosts = make([]string, len(cs.Call.Props.Hosts))
		copy(csCopy.Call.Props.Hosts, cs.Call.Props.Hosts)
	}
	if cs.Props.DismissedNotification != nil {
		csCopy.Props.DismissedNotification = make(map[string]bool, len(cs.Call.Props.DismissedNotification))
		for k, v := range cs.Call.Props.DismissedNotification {
			csCopy.Props.DismissedNotification[k] = v
		}
	}
	if cs.Props.Participants != nil {
		csCopy.Props.Participants = make(map[string]struct{}, len(cs.Call.Props.Participants))
		for k, v := range cs.Call.Props.Participants {
			csCopy.Props.Participants[k] = v
		}
	}

	// Sessions
	if cs.sessions != nil {
		csCopy.sessions = make(map[string]*public.CallSession, len(cs.sessions))
		for k := range cs.sessions {
			csCopy.sessions[k] = new(public.CallSession)
			*csCopy.sessions[k] = *cs.sessions[k]
		}
	}

	// Jobs
	if cs.Recording != nil {
		csCopy.Recording = new(public.CallJob)
		*csCopy.Recording = *cs.Recording
	}
	if cs.Transcription != nil {
		csCopy.Transcription = new(public.CallJob)
		*csCopy.Transcription = *cs.Transcription
	}
	if cs.LiveCaptions != nil {
		csCopy.LiveCaptions = new(public.CallJob)
		*csCopy.LiveCaptions = *cs.LiveCaptions
	}

	if cs.endReasonOverride != nil {
		reason := *cs.endReasonOverride
		csCopy.endReasonOverride = &reason
	}

	return csCopy
}

type UserStateClient struct {
	SessionID        string `json:"session_id"`
	UserID           string `json:"user_id"`
	IsSIPParticipant bool   `json:"is_sip_participant,omitempty"`
}

type CallStateClient struct {
	ID      string `json:"id"`
	StartAt int64  `json:"start_at"`

	Sessions []UserStateClient `json:"sessions"`

	ThreadID string `json:"thread_id"`
	PostID   string `json:"post_id"`

	ScreenSharingSessionID string          `json:"screen_sharing_session_id"`
	OwnerID                string          `json:"owner_id"`
	HostID                 string          `json:"host_id"`
	Recording              *JobStateClient `json:"recording,omitempty"`
	Transcription          *JobStateClient `json:"transcription,omitempty"`
	LiveCaptions           *JobStateClient `json:"live_captions,omitempty"`
	DismissedNotification  map[string]bool `json:"dismissed_notification,omitempty"`

	Type          string `json:"type,omitempty"`
	PhoneNumber   string `json:"phone_number,omitempty"`
	DisplayNumber string `json:"display_number,omitempty"`
	DisplayLabel  string `json:"display_label,omitempty"`
	TargetUserID  string `json:"target_user_id,omitempty"`
}

type JobStateClient struct {
	Type    public.JobType `json:"type"`
	InitAt  int64          `json:"init_at"`
	StartAt int64          `json:"start_at"`
	EndAt   int64          `json:"end_at"`
	Err     string         `json:"err,omitempty"`
}

func (js *JobStateClient) toMap() map[string]interface{} {
	if js == nil {
		return nil
	}
	return map[string]interface{}{
		"type":     string(js.Type),
		"init_at":  js.InitAt,
		"start_at": js.StartAt,
		"end_at":   js.EndAt,
		"err":      js.Err,
	}
}

func getClientStateFromCallJob(job *public.CallJob) *JobStateClient {
	if job == nil {
		return nil
	}
	return &JobStateClient{
		Type:    job.Type,
		InitAt:  job.InitAt,
		StartAt: job.StartAt,
		EndAt:   job.EndAt,
		Err:     job.Props.Err,
	}
}

func (cs *callState) getRecording() (*public.CallJob, error) {
	if cs == nil {
		return nil, fmt.Errorf("no call ongoing")
	}
	if cs.Recording == nil {
		return nil, fmt.Errorf("no recording ongoing")
	}
	return cs.Recording, nil
}

func (cs *callState) getTranscription() (*public.CallJob, error) {
	if cs == nil {
		return nil, fmt.Errorf("no call ongoing")
	}
	if cs.Transcription == nil {
		return nil, fmt.Errorf("no transcription ongoing")
	}
	return cs.Transcription, nil
}

func (cs *callState) getLiveCaptions() (*public.CallJob, error) {
	if cs == nil {
		return nil, fmt.Errorf("no call ongoing")
	}
	if cs.LiveCaptions == nil {
		return nil, fmt.Errorf("no live captions ongoing")
	}
	return cs.LiveCaptions, nil
}

func (cs *callState) getHostID(botID string) string {
	// Unconfirmed sessions (token issued, LiveKit not yet connected) must not hold
	// the host role over a confirmed participant. If nobody is confirmed yet, the
	// first joiner still gets host at token time.
	anyConfirmed := false
	for _, session := range cs.sessions {
		if session.UserID != botID && session.ConfirmedAt > 0 {
			anyConfirmed = true
			break
		}
	}

	if cs.Call.Props.HostLockedUserID != "" && cs.isUserConfirmedInCall(cs.Call.Props.HostLockedUserID) {
		return cs.Call.Props.HostLockedUserID
	}

	currentHostID := cs.Call.GetHostID()

	// If the current host is a non-SIP, non-bot participant still in the call, keep them.
	if currentHostID != "" && currentHostID != botID {
		for _, session := range cs.sessions {
			if session.UserID == currentHostID && !session.IsSIPParticipant && (session.ConfirmedAt > 0 || !anyConfirmed) {
				return currentHostID
			}
		}
	}

	// Current host has left, is unconfirmed, is a SIP participant, or is the bot.
	// Find the best candidate: prefer confirmed over unconfirmed, then non-SIP
	// over SIP, then earliest joiner.
	var best *public.CallSession
	for _, session := range cs.sessions {
		if session.UserID == botID {
			continue
		}
		if best == nil || isBetterHostCandidate(session, best) {
			best = session
		}
	}

	if best == nil {
		return ""
	}
	return best.UserID
}

func isBetterHostCandidate(a, b *public.CallSession) bool {
	if (a.ConfirmedAt > 0) != (b.ConfirmedAt > 0) {
		return a.ConfirmedAt > 0
	}
	if a.IsSIPParticipant != b.IsSIPParticipant {
		return !a.IsSIPParticipant
	}
	return a.JoinAt < b.JoinAt
}

// isUserConfirmedInCall reports whether the user has a session LiveKit has
// confirmed as connected.
func (cs *callState) isUserConfirmedInCall(userID string) bool {
	for _, session := range cs.sessions {
		if session.UserID == userID && session.ConfirmedAt > 0 {
			return true
		}
	}
	return false
}

func (cs *callState) getClientState(botID, userID string) *CallStateClient {
	states := cs.getStates(botID)

	// For now, only send the user's own dismissed state.
	var dismissed map[string]bool
	if cs.Props.DismissedNotification[userID] {
		dismissed = map[string]bool{
			userID: true,
		}
	}

	return &CallStateClient{
		ID:      cs.ID,
		StartAt: cs.StartAt,

		Sessions:               states,
		ThreadID:               cs.ThreadID,
		PostID:                 cs.PostID,
		ScreenSharingSessionID: cs.Props.ScreenSharingSessionID,
		OwnerID:                cs.OwnerID,
		HostID:                 cs.GetHostID(),
		Recording:              getClientStateFromCallJob(cs.Recording),
		Transcription:          getClientStateFromCallJob(cs.Transcription),
		LiveCaptions:           getClientStateFromCallJob(cs.LiveCaptions),
		DismissedNotification:  dismissed,
		Type:                   cs.Props.Type,
		PhoneNumber:            cs.Props.PhoneNumber,
		DisplayNumber:          cs.Props.DisplayNumber,
		DisplayLabel:           cs.Props.DisplayLabel,
		TargetUserID:           cs.Props.TargetUserID,
	}
}

func (cs *callState) getStates(botID string) []UserStateClient {
	states := make([]UserStateClient, 0, len(cs.sessions))
	for _, session := range cs.sessions {
		// We don't want to expose to the client that the bot is in a call.
		if session.UserID == botID {
			continue
		}
		// An unconfirmed session was never announced to clients and may never
		// connect (MM-71298), so it must not appear in the snapshot either.
		if session.ConfirmedAt == 0 {
			continue
		}
		states = append(states, UserStateClient{
			SessionID:        session.ID,
			UserID:           session.UserID,
			IsSIPParticipant: session.IsSIPParticipant,
		})
	}
	return states
}

func (cs *callState) onlyUserLeft(userID string) bool {
	var found bool
	for _, session := range cs.sessions {
		if session.UserID != userID {
			return false
		}
		found = true
	}
	return found
}

// distinctNonBotUserIDs returns the set of users connected to the call, ignoring the Calls bot and
// collapsing a user's multiple devices into one entry. A DM call with one entry here has not been
// answered: only the caller is in it, however many clients they joined from.
func (cs *callState) distinctNonBotUserIDs(botID string) map[string]struct{} {
	users := make(map[string]struct{}, len(cs.sessions))
	for _, session := range cs.sessions {
		if session.UserID == botID {
			continue
		}
		users[session.UserID] = struct{}{}
	}
	return users
}

func (p *Plugin) getCallStateFromCall(call *public.Call, fromWriter bool) (*callState, error) {
	if call == nil {
		return nil, fmt.Errorf("call should not be nil")
	}

	state := &callState{
		Call: *call,
	}

	participants := make(map[string]struct{}, len(call.Participants))
	for _, p := range call.Participants {
		participants[p] = struct{}{}
	}

	sessions, err := p.store.GetCallSessions(call.ID, db.GetCallSessionOpts{
		FromWriter: fromWriter,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to get call sessions: %w", err)
	}
	state.sessions = sessions

	jobs, err := p.store.GetActiveCallJobs(call.ID, db.GetCallJobOpts{
		FromWriter: fromWriter,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to get call jobs: %w", err)
	}
	state.Recording = jobs[public.JobTypeRecording]
	state.Transcription = jobs[public.JobTypeTranscribing]
	state.LiveCaptions = jobs[public.JobTypeCaptioning]

	return state, nil
}

func (p *Plugin) getCallState(channelID string, fromWriter bool) (*callState, error) {
	defer func(start time.Time) {
		p.metrics.ObserveAppHandlersTime("getCallState", time.Since(start).Seconds())
	}(time.Now())

	call, err := p.store.GetActiveCallByChannelID(channelID, db.GetCallOpts{
		FromWriter: fromWriter,
	})
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		return nil, fmt.Errorf("failed to get active call: %w", err)
	}

	if call == nil {
		return nil, nil
	}

	return p.getCallStateFromCall(call, fromWriter)
}

func (p *Plugin) cleanUpState() error {
	p.LogDebug("cleaning up calls state")

	calls, err := p.store.GetAllActiveCalls(db.GetCallOpts{FromWriter: true})
	if err != nil {
		return fmt.Errorf("failed to get all active calls: %w", err)
	}

	for _, call := range calls {
		if err := p.lockCall(call.ChannelID); err != nil {
			p.LogError("failed to lock call", "err", err.Error())
			continue
		}

		emitAttendance, err := p.cleanCallState(call, "cleanup_on_restart", callEndReasonNormal)
		if err != nil {
			p.unlockCall(call.ChannelID)
			return fmt.Errorf("failed to clean up state: %w", err)
		}

		p.unlockCall(call.ChannelID)
		if emitAttendance != nil {
			emitAttendance()
		}
	}

	return nil
}

// NOTE: cleanCallState is meant to be called under lock (on channelID) so that
// the operation can be performed atomically. reason identifies what triggered
// the call to end (e.g. host_end, cleanup_on_restart) for forensic logging.
// endReason is what the call post should say happened; reason is the coarser label the call-ended
// log line carries.
//
// It returns an emitAttendance closure that writes the "call ended" audit line.
// That closure makes a network call to resolve the channel name, so the caller
// must run it after releasing the call lock. It is nil only when there is no
// call to clean up.
func (p *Plugin) cleanCallState(call *public.Call, reason string, endReason callEndReason) (func(), error) {
	if call == nil {
		return nil, nil
	}

	// A call that ended before it was announced (e.g. a phone call whose dial
	// failed) has no post to update.
	if call.PostID != "" {
		if _, err := p.updateCallPostEnded(call.PostID, mapKeys(call.Props.Participants), endReason); err != nil {
			p.LogError("failed to update call post", "err", err.Error())
		}
	}

	if call.EndAt == 0 {
		setCallEnded(call)
	}

	// Completeness backstop: on a restart/forced cleanup the per-leave and
	// per-screen-share-stop writes for anyone still in the call never fired, so
	// stamp them at the call's end time. This is what makes leave and screen-share
	// stop times durable across a crash.
	p.recordLeaveBackstop(call)
	p.recordScreenShareBackstop(call)

	deleted, err := p.store.DeleteCallsSessions(call.ID)
	if err != nil {
		p.LogError("failed to delete calls sessions", "err", err.Error())
	}

	p.LogInfo("call ended",
		"callID", call.ID,
		"channelID", call.ChannelID,
		"nodeID", p.nodeID,
		"reason", reason,
		"sessionsDeleted", deleted)
	// Gather the attendance line under the lock; the caller writes it after unlock.
	emitAttendance := p.collectCallAttendance(call)

	jobs, err := p.store.GetActiveCallJobs(call.ID, db.GetCallJobOpts{
		FromWriter: true,
	})
	if err != nil {
		p.LogError("failed to get call jobs", "err", err.Error())
	}
	for _, job := range jobs {
		if job.EndAt == 0 {
			job.EndAt = time.Now().UnixMilli()
			if err := p.updateCallJob(call.ChannelID, job); err != nil {
				p.LogError("failed to update call job", "err", err.Error())
			}

			if job.Type == public.JobTypeRecording {
				p.publishWebSocketEvent(wsEventCallJobState, map[string]interface{}{
					"callID":   call.ChannelID,
					"jobState": getClientStateFromCallJob(job).toMap(),
				}, &WebSocketBroadcast{ChannelID: call.ChannelID, ReliableClusterSend: true})
			}
		}
	}

	return emitAttendance, p.store.UpdateCall(call)
}

func setCallEnded(call *public.Call) {
	call.EndAt = time.Now().UnixMilli()
	call.Participants = mapKeys(call.Props.Participants)
	call.Props.DismissedNotification = nil
	call.Props.NodeID = ""
	call.Props.Hosts = nil
	call.Props.Participants = nil
}

// publishCallEnd tells the channel the call is over. reason carries the same
// value as the call post's call_status, so the client that placed a phone call
// can say how it ended.
func (p *Plugin) publishCallEnd(channelID, callID string, endReason callEndReason) {
	p.publishWebSocketEvent(wsEventCallEnd, map[string]interface{}{
		"call_id": callID,
		"reason":  endReason.status(),
	}, &WebSocketBroadcast{
		ChannelID:           channelID,
		ReliableClusterSend: true,
	})
}
