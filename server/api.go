// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/time/rate"

	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/gorilla/mux"
	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
	"github.com/livekit/protocol/webhook"
)

const requestBodyMaxSizeBytes = 1024 * 1024 // 1MB

// Stable error IDs for SIP outbound dialing errors. Clients should match on
// these rather than on human-readable message strings.
const (
	errIDInvalidNumber         = "invalid_number"
	errIDAmbiguousNumber       = "ambiguous_number"
	errIDOutboundDisabled      = "outbound_disabled"
	errIDOutboundNotConfigured = "outbound_not_configured"
	errIDSIPNumberNotAllowed   = "sip_number_not_allowed"
	errIDSIPTeamNotAllowed     = "sip_team_not_allowed"
	errIDSIPLicenseRequired    = "sip_license_required"
	errIDCallInProgress        = "call_in_progress"
	errIDNoActiveCall          = "no_active_call"
	errIDDialFailed            = "dial_failed"
	errIDInvalidTarget         = "invalid_target"
)

var errInvalidPhoneCallTarget = errors.New("invalid target user")

// livekitTokenTTL only has to cover the gap between minting a token and the
// client connecting: once connected, LiveKit refreshes the token itself over
// signaling and the plugin is not involved. Keeping it short bounds how long a
// cached or leaked token could be replayed to rejoin a call without going back
// through the join permission check.
const livekitTokenTTL = 10 * time.Minute

// logsUploadMaxSizeBytes is larger than the client's MAX_ACCUMULATED_LOG_SIZE
// (1MB) to leave margin for JSON-escaping overhead: newlines, quotes and
// control chars in the log text inflate the encoded body beyond the raw log
// size, and the JSON wrapper fields add a little more on top.
const logsUploadMaxSizeBytes = 2 * 1024 * 1024 // 2MB

func (p *Plugin) handleGetVersion(w http.ResponseWriter, _ *http.Request) {
	p.mut.RLock()
	defer p.mut.RUnlock()

	info := public.VersionInfo{
		Version: manifest.Version,
		Build:   buildHash,
		FIPS:    fipsEnabled(),
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(info); err != nil {
		p.LogError(err.Error())
	}
}

// DEPRECATED in v1
func (p *Plugin) handleGetCallChannelState(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	channelID := mux.Vars(r)["channel_id"]

	// We should go through only if the user has permissions to the requested channel
	// or if the user is the Calls bot.
	if !(p.isBotSession(r) || p.API.HasPermissionToChannel(userID, channelID, model.PermissionReadChannel)) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	channel, err := p.store.GetCallsChannel(channelID, db.GetCallsChannelOpts{})
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		p.LogError(err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	if channel == nil {
		cfg := p.getConfiguration()
		channel = &public.CallsChannel{
			ChannelID: channelID,
			Enabled:   cfg.DefaultEnabled != nil && *cfg.DefaultEnabled,
		}
	}

	call, err := p.store.GetActiveCallByChannelID(channelID, db.GetCallOpts{})
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		p.LogError(err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// No call ongoing, we send the channel info only.
	if call == nil {
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(channel); err != nil {
			p.LogError(err.Error())
		}
		return
	}

	cs, err := p.getCallStateFromCall(call, false)
	if err != nil {
		p.LogError(err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// Here we need to keep backwards compatibility so we send both
	// channel info and current call state, as expected by our older clients.
	data := map[string]any{}
	data["channel_id"] = channel.ChannelID
	data["enabled"] = channel.Enabled
	data["call"] = cs.getClientState(p.getBotID(), userID)

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(data); err != nil {
		p.LogError(err.Error())
	}
}

func (p *Plugin) handleGetCallState(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	channelID := mux.Vars(r)["channel_id"]

	if !(p.isBotSession(r) || p.API.HasPermissionToChannel(userID, channelID, model.PermissionReadChannel)) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleGetCallState: failed to get call state", "err", err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer p.unlockCall(channelID)

	if state == nil {
		http.Error(w, "no call ongoing", http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(state.getClientState(p.getBotID(), userID)); err != nil {
		p.LogError("handleGetCallState: failed to encode response", "err", err.Error())
	}
}

func (p *Plugin) handleGetCallActive(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	channelID := mux.Vars(r)["channel_id"]

	// We should go through only if the user has permissions to the requested channel
	// or if the user is the Calls bot.
	if !(p.isBotSession(r) || p.API.HasPermissionToChannel(userID, channelID, model.PermissionReadChannel)) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	active, err := p.store.GetCallActive(channelID, db.GetCallOpts{FromWriter: true})
	if err != nil {
		p.LogError(err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(map[string]bool{"active": active}); err != nil {
		p.LogError(err.Error())
	}
}

func (p *Plugin) hasPermissionToChannel(cm *model.ChannelMember, perm *model.Permission) bool {
	if cm == nil {
		return false
	}

	if p.API.RolesGrantPermission(cm.GetRoles(), perm.Id) {
		return true
	}

	channel, appErr := p.API.GetChannel(cm.ChannelId)
	if appErr == nil {
		return p.API.HasPermissionToTeam(cm.UserId, channel.TeamId, perm)
	}

	return p.API.HasPermissionTo(cm.UserId, perm)
}

func (p *Plugin) handleGetAllCallChannelStates(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")

	// Clients that act on absence (e.g. ending calls missing from the list after a
	// reconnect) set fresh=true so a lagging replica can't report a live call as gone.
	fromWriter := r.URL.Query().Get("fresh") == "true"

	channelMembers := map[string]*model.ChannelMember{}
	var page int
	perPage := 200

	// getting all channel members for the asking user.
	for {
		cms, appErr := p.API.GetChannelMembersForUser("", userID, page, perPage)
		if appErr != nil {
			p.LogError(appErr.Error())
			http.Error(w, appErr.Error(), http.StatusInternalServerError)
			return
		}
		for i := range cms {
			channelMembers[cms[i].ChannelId] = cms[i]
		}
		if len(cms) < perPage {
			break
		}
		page++
	}

	channels, err := p.store.GetAllCallsChannels(db.GetCallsChannelOpts{FromWriter: fromWriter})
	if err != nil {
		p.LogError("failed to get all calls channels", "err", err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	calls, err := p.store.GetAllActiveCalls(db.GetCallOpts{FromWriter: fromWriter})
	if err != nil {
		p.LogError("failed to get all active calls", "err", err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	callsMap := make(map[string]*public.Call)
	for _, call := range calls {
		// only include calls user has access to
		if p.hasPermissionToChannel(channelMembers[call.ChannelID], model.PermissionReadChannel) {
			callsMap[call.ChannelID] = call
		}
	}

	data := []any{}
	// loop on channels to check membership/permissions
	for _, ch := range channels {
		if !p.hasPermissionToChannel(channelMembers[ch.ChannelID], model.PermissionReadChannel) {
			continue
		}

		channelData := map[string]any{
			"channel_id": ch.ChannelID,
			"enabled":    ch.Enabled,
		}
		if call := callsMap[ch.ChannelID]; call != nil {
			cs, err := p.getCallStateFromCall(call, fromWriter)
			if err != nil {
				p.LogError(err.Error())
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			channelData["call"] = cs.getClientState(p.getBotID(), userID)
			delete(callsMap, ch.ChannelID)
		}

		// Here we need to keep backwards compatibility so we send both
		// channel info and current call state, as expected by our older clients.
		data = append(data, channelData)
	}

	// We also need to include any active calls that may not have an explicit entry in
	// calls_v2_channels
	for _, call := range callsMap {
		cs, err := p.getCallStateFromCall(call, fromWriter)
		if err != nil {
			p.LogError(err.Error())
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}

		data = append(data, map[string]any{
			"channel_id": call.ChannelID,
			"call":       cs.getClientState(p.getBotID(), userID),
		})
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(data); err != nil {
		p.LogError(err.Error())
	}
}

func (p *Plugin) handleDismissNotification(w http.ResponseWriter, r *http.Request) {
	var res httpResponse
	defer p.httpAudit("handleDismissNotification", &res, w, r)

	userID := r.Header.Get("Mattermost-User-Id")
	channelID := mux.Vars(r)["channel_id"]

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		res.Err = fmt.Errorf("failed to lock call: %w", err).Error()
		res.Code = http.StatusInternalServerError
		return
	}
	defer p.unlockCall(channelID)

	if state == nil {
		res.Err = "no call ongoing"
		res.Code = http.StatusBadRequest
		return
	}

	if state.Call.Props.DismissedNotification == nil {
		state.Call.Props.DismissedNotification = make(map[string]bool)
	}
	state.Call.Props.DismissedNotification[userID] = true

	if err := p.store.UpdateCall(&state.Call); err != nil {
		res.Err = fmt.Errorf("failed to update call: %w", err).Error()
		res.Code = http.StatusInternalServerError
		return
	}

	// For now, only send to the user that dismissed the notification. May change in the future.
	p.publishWebSocketEvent(wsEventUserDismissedNotification, map[string]interface{}{
		"userID": userID,
		"callID": state.Call.ID,
	}, &WebSocketBroadcast{UserID: userID, ReliableClusterSend: true})

	res.Code = http.StatusOK
	res.Msg = "success"
}

// declineCall ends a ringing DM call on behalf of the callee, disconnecting the caller and
// recording the outcome on the call post. Callers must ensure channelID belongs to a DM channel.
func (p *Plugin) declineCall(channelID, userID string) (int, error) {
	if !p.API.HasPermissionToChannel(userID, channelID, model.PermissionCreatePost) {
		return http.StatusForbidden, fmt.Errorf("forbidden")
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		return http.StatusInternalServerError, fmt.Errorf("failed to lock call: %w", err)
	}
	unlocked := false
	defer func() {
		if !unlocked {
			p.unlockCall(channelID)
		}
	}()

	if state == nil {
		return http.StatusBadRequest, fmt.Errorf("no call ongoing")
	}

	// Owning a session means the requester is in the call already, either as the caller or because
	// they answered on another device. Neither is a decline.
	for _, sess := range state.sessions {
		if sess.UserID == userID {
			return http.StatusForbidden, fmt.Errorf("cannot decline a call the user is already in")
		}
	}

	// More than one distinct user connected means the call was answered elsewhere before this
	// decline landed. Nothing to do, and nothing to report as an error either.
	if len(state.distinctNonBotUserIDs(p.getBotID())) != 1 {
		return http.StatusOK, nil
	}

	callID := state.Call.ID

	p.cancelDMNoAnswerTimer(channelID)

	if err := p.cleanCallState(&state.Call, "dm_declined", callEndReasonDeclined); err != nil {
		return http.StatusInternalServerError, fmt.Errorf("failed to clean call state: %w", err)
	}

	unlocked = true
	p.unlockCall(channelID)

	p.endDMCallRoom("declineCall", channelID)

	p.LogInfo("DM call was declined",
		"callID", callID,
		"channelID", channelID,
		"userID", userID,
		"nodeID", p.nodeID)

	// Tell the channel the call ended so bystander UI clears; the caller's widget teardown is
	// driven by LiveKit.
	p.publishCallEnd(channelID, callID, callEndReasonDeclined)

	// Declining is also a dismissal, so the callee's own incoming-call notification goes away
	// without them having to dismiss it separately.
	p.publishWebSocketEvent(wsEventUserDismissedNotification, map[string]interface{}{
		"userID": userID,
		"callID": callID,
	}, &WebSocketBroadcast{UserID: userID, ReliableClusterSend: true})

	return http.StatusOK, nil
}

func (p *Plugin) handleDeclineCall(w http.ResponseWriter, r *http.Request) {
	var res httpResponse
	defer p.httpAudit("handleDeclineCall", &res, w, r)

	userID := r.Header.Get("Mattermost-User-Id")
	channelID := mux.Vars(r)["channel_id"]

	channel, appErr := p.API.GetChannel(channelID)
	if appErr != nil {
		res.Err = fmt.Errorf("failed to get channel: %w", appErr).Error()
		res.Code = http.StatusInternalServerError
		return
	}
	if channel.Type != model.ChannelTypeDirect {
		res.Err = "decline is only supported for DM calls"
		res.Code = http.StatusBadRequest
		return
	}

	code, err := p.declineCall(channelID, userID)
	if err != nil {
		res.Err = err.Error()
		res.Code = code
		return
	}

	res.Code = http.StatusOK
	res.Msg = "success"
}

func (p *Plugin) handleServeStandalone(w http.ResponseWriter, r *http.Request) {
	// Referrer-based CSRF protection
	referrer := r.Header.Get("Referer")
	userAgent := r.UserAgent()

	// Allow desktop or recorder (which uses our custom recorder header), or E2E
	isDesktopApp := strings.Contains(userAgent, "Mattermost") && strings.Contains(userAgent, "Electron")
	hasRecorderHeader := r.Header.Get("X-Calls-Recorder") == "true"
	hasE2EHeader := r.Header.Get("X-Calls-E2E") == "true"
	needsReferrerCheck := !(isDesktopApp || hasRecorderHeader || hasE2EHeader)
	if needsReferrerCheck {
		if referrer != "" {
			// For web browsers, check referrer for CSRF protection
			referrerURL, err := url.Parse(referrer)
			if err != nil {
				p.LogWarn("Serve standalone, BLOCKED: Invalid referrer", "err", err.Error())
				http.Error(w, "Forbidden", http.StatusForbidden)
				return
			}

			if referrerURL.Host != r.Host {
				p.LogWarn("Serve standalone, BLOCKED: Cross-origin referrer", "from", referrerURL.Host, "to", r.Host)
				http.Error(w, "Forbidden", http.StatusForbidden)
				return
			}

			// Allow same-origin referrers
		} else {
			// No referrer - could be direct navigation (OK) or malicious site with referrer policy
			p.LogWarn("Serve standalone, BLOCKED: no referrer")
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
	}

	bundlePath, err := p.API.GetBundlePath()
	if err != nil {
		p.LogError(err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	standalonePath := filepath.Join(bundlePath, "standalone/dist/")

	http.StripPrefix("/standalone/", http.FileServer(http.Dir(standalonePath))).ServeHTTP(w, r)
}

func (p *Plugin) permissionToEnableDisableChannel(userID, channelID string) (bool, *model.AppError) {
	// If TestMode (DefaultEnabled=false): only sysadmins can modify
	// If LiveMode (DefaultEnabled=true): channel, team, sysadmin, DM/GM participants can modify

	// Sysadmin has permission regardless
	if p.API.HasPermissionTo(userID, model.PermissionManageSystem) {
		return true, nil
	}

	// if DefaultEnabled=false, no-one else has permissions
	cfg := p.getConfiguration()
	if cfg.DefaultEnabled != nil && !*cfg.DefaultEnabled {
		return false, nil
	}

	// Must be live mode.

	// Channel admin?
	channel, appErr := p.API.GetChannel(channelID)
	if appErr != nil {
		return false, appErr
	}
	cm, appErr := p.API.GetChannelMember(channelID, userID)
	if appErr != nil {
		return false, appErr
	}
	if cm.SchemeAdmin {
		return true, nil
	}

	// Team admin?
	if p.API.HasPermissionToTeam(userID, channel.TeamId, model.PermissionManageTeam) {
		return true, nil
	}

	// DM/GM participant
	switch channel.Type {
	case model.ChannelTypeDirect, model.ChannelTypeGroup:
		if p.API.HasPermissionToChannel(userID, channelID, model.PermissionCreatePost) {
			return true, nil
		}
	}

	return false, nil
}

func (p *Plugin) handlePostCallsChannel(w http.ResponseWriter, r *http.Request) {
	var res httpResponse
	defer p.httpAudit("handlePostCallsChannel", &res, w, r)

	userID := r.Header.Get("Mattermost-User-Id")
	channelID := mux.Vars(r)["channel_id"]

	if permission, appErr := p.permissionToEnableDisableChannel(userID, channelID); appErr != nil || !permission {
		res.Err = "Forbidden"
		if appErr != nil {
			res.Err = appErr.Error()
		}
		res.Code = http.StatusForbidden
		return
	}

	var channel public.CallsChannel
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, requestBodyMaxSizeBytes)).Decode(&channel); err != nil {
		res.Err = err.Error()
		res.Code = http.StatusBadRequest
		return
	}

	// Read from the writer: this decides between create and update of the row we are about to write.
	storedChannel, err := p.store.GetCallsChannel(channelID, db.GetCallsChannelOpts{FromWriter: true})
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		res.Err = fmt.Errorf("failed to get calls channel: %w", err).Error()
		res.Code = http.StatusInternalServerError
		return
	}

	defer func() {
		if res.Err != "" {
			return
		}
		if err := json.NewEncoder(w).Encode(storedChannel); err != nil {
			p.LogError(err.Error())
		}
	}()

	if storedChannel == nil {
		storedChannel = &public.CallsChannel{
			ChannelID: channelID,
			Enabled:   channel.Enabled,
			Props:     channel.Props,
		}
		if err := p.store.CreateCallsChannel(storedChannel); err != nil {
			res.Err = fmt.Errorf("failed to create calls channel: %w", err).Error()
			res.Code = http.StatusInternalServerError
			return
		}
	} else {
		storedChannel.ChannelID = channelID
		storedChannel.Enabled = channel.Enabled
		storedChannel.Props = channel.Props
		if err := p.store.UpdateCallsChannel(storedChannel); err != nil {
			res.Err = fmt.Errorf("failed to update calls channel: %w", err).Error()
			res.Code = http.StatusInternalServerError
			return
		}
	}

	var evType string
	if storedChannel.Enabled {
		evType = "channel_enable_voice"
	} else {
		evType = "channel_disable_voice"
	}

	p.publishWebSocketEvent(evType, nil, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
}

func (p *Plugin) handleGetLiveKitToken(w http.ResponseWriter, r *http.Request) {
	var res httpResponse
	defer p.httpAudit("handleGetLiveKitToken", &res, w, r)

	requestingUserID := r.Header.Get("Mattermost-User-Id")
	requestingChannelID := r.URL.Query().Get("channel_id")
	if requestingChannelID == "" {
		res.Err = "channel_id is required"
		res.Code = http.StatusBadRequest
		return
	}

	requestingSessionID := r.URL.Query().Get("session_id")
	if requestingSessionID == "" {
		res.Err = "session_id is required"
		res.Code = http.StatusBadRequest
		return
	}

	// Require the requesting user to have read permissions on the requested channel.
	// The recording/transcribing bot is exempt: it's never a channel member, so it
	// can't satisfy this check. Its authorization is instead established below by
	// owning a valid call session tied to the active call, which it can only obtain
	// through the job-gated bot join.
	if requestingUserID != p.getBotID() &&
		!p.API.HasPermissionToChannel(requestingUserID, requestingChannelID, model.PermissionReadChannel) {
		res.Err = "Forbidden"
		res.Code = http.StatusForbidden
		return
	}

	// Require the session to belong to the requesting user to prevent unauthorized token minting.
	// Read from the writer: this is a security gate that immediately follows the join write
	// (especially the recorder bot's job-gated join), and a read-replica lag under load would
	// otherwise miss the just-written session and 403 a legitimate request.
	callSession, err := p.store.GetCallSession(requestingSessionID, db.GetCallSessionOpts{FromWriter: true})
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		p.LogError("failed to get call session", "err", err.Error(), "session_id", requestingSessionID)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}
	if callSession == nil || callSession.UserID != requestingUserID {
		res.Err = "Forbidden"
		res.Code = http.StatusForbidden
		return
	}

	// Require the session to belong to the active call in the requested channel.
	// Read from the writer for the same reason as the session lookup above.
	activeCall, err := p.store.GetActiveCallByChannelID(requestingChannelID, db.GetCallOpts{FromWriter: true})
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		p.LogError("failed to get active call", "err", err.Error(), "channel_id", requestingChannelID)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}
	if activeCall == nil || activeCall.ID != callSession.CallID {
		res.Err = "Forbidden"
		res.Code = http.StatusForbidden
		return
	}

	var allowCamera bool
	if cfg := p.getConfiguration(); requestingUserID != p.getBotID() && cfg.dmVideoEnabled() {
		channel, appErr := p.API.GetChannel(requestingChannelID)
		if appErr != nil {
			p.LogError("failed to get channel", "err", appErr.Error(), "channel_id", requestingChannelID)
			res.Err = "Internal server error"
			res.Code = http.StatusInternalServerError
			return
		}
		allowCamera = cfg.cameraAllowed(channel.Type, activeCall.Props.Type)
	}

	token, lkURL, err := p.mintLiveKitToken(requestingUserID, requestingChannelID, requestingSessionID, allowCamera)
	if err != nil {
		res.Err = err.Error()
		res.Code = http.StatusInternalServerError
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(map[string]string{
		"token": token,
		"url":   lkURL,
	}); err != nil {
		p.LogError("failed to encode LiveKit token response", "err", err.Error())
	}
}

// mintLiveKitToken generates a LiveKit access token for the given user and call
// session, returning the token and the signaling URL the caller should use. The
// room is the channel; the identity carries both user and session so multiple
// sessions of the same user are distinct participants. allowCamera adds the
// camera to the sources a user may publish; it is ignored for the bot.
func (p *Plugin) mintLiveKitToken(userID, channelID, sessionID string, allowCamera bool) (string, string, error) {
	cfg := p.getConfiguration()
	lkURL := cfg.getLiveKitURL()
	if lkURL == "" || cfg.LiveKitAPIKey == "" || cfg.LiveKitAPISecret == "" {
		return "", "", errLiveKitNotConfigured
	}

	// Bot (recorder/transcriber) jobs may reach LiveKit at a different address than
	// browser clients do, so hand them the bot-specific signaling URL if configured.
	if userID == p.getBotID() {
		lkURL = cfg.getLiveKitURLForBot()
	}

	user, appErr := p.API.GetUser(userID)
	if appErr != nil {
		return "", "", appErr
	}

	at := auth.NewAccessToken(cfg.LiveKitAPIKey, cfg.LiveKitAPISecret)
	grant := &auth.VideoGrant{
		RoomJoin: true,
		Room:     channelID,
	}
	if userID == p.getBotID() {
		// The recording/transcribing bot only consumes media — it never publishes
		// tracks and never updates its own metadata (no raised hand). The one
		// exception is data: live captions are published as data messages, and
		// LiveKit silently drops them without CanPublishData. Grant it only when
		// live captions are on so the bot token can't otherwise inject data into
		// the call.
		grant.SetCanPublish(false)
		grant.SetCanPublishData(cfg.liveCaptionsEnabled())
		grant.SetCanSubscribe(true)

		// Flag the bot on the LiveKit side so clients can filter it out of the
		// participant list regardless of how they learn about participants. The
		// attribute is server-set (does not require CanUpdateOwnMetadata, which is
		// deliberately off for the bot) and surfaces on RemoteParticipant.attributes.
		at.SetAttributes(map[string]string{livekitAttributeBot: "true"})
	} else {
		grant.SetCanUpdateOwnMetadata(true)

		sources := []livekit.TrackSource{
			livekit.TrackSource_MICROPHONE,
			livekit.TrackSource_SCREEN_SHARE,
			livekit.TrackSource_SCREEN_SHARE_AUDIO,
		}
		if allowCamera {
			sources = append(sources, livekit.TrackSource_CAMERA)
		}
		grant.SetCanPublishSources(sources)
	}
	at.SetVideoGrant(grant).
		SetIdentity(composeLivekitIdentity(userID, sessionID)).
		SetName(user.Id).
		SetValidFor(livekitTokenTTL)

	token, err := at.ToJWT()
	if err != nil {
		return "", "", fmt.Errorf("failed to generate LiveKit token: %w", err)
	}

	return token, lkURL, nil
}

// phoneCallResponse is returned by handlePhoneCall. It extends the standard
// LiveKit session response with the call and channel identifiers the client needs.
type phoneCallResponse struct {
	SessionID string           `json:"session_id"`
	Token     string           `json:"token"`
	URL       string           `json:"url"`
	BotUserID string           `json:"bot_user_id"`
	CallID    string           `json:"call_id"`
	ChannelID string           `json:"channel_id"`
	CallState *CallStateClient `json:"call_state"`
}

// handlePhoneCall is a self-contained phone-call endpoint: it validates the
// request, resolves the bot DM channel, creates a LiveKit session and returns
// everything the client needs to connect in a single round trip. It records the
// intent to dial; the dial itself happens once the caller has joined the room.
func (p *Plugin) handlePhoneCall(w http.ResponseWriter, r *http.Request) {
	var res httpResponse
	defer p.httpAudit("handlePhoneCall", &res, w, r)

	userID := r.Header.Get("Mattermost-User-Id")

	var req struct {
		Number string `json:"number"`
		// TargetUserID names the Mattermost user whose number is being dialed, when the
		// call was placed from their DM header or profile popover. DisplayLabel is the
		// name of the number (e.g. the profile attribute it came from).
		TargetUserID string `json:"target_user_id"`
		DisplayLabel string `json:"display_label"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, requestBodyMaxSizeBytes)).Decode(&req); err != nil {
		res.Err = "invalid request body"
		res.Code = http.StatusBadRequest
		return
	}

	cfg := p.getConfiguration()

	number, err := cfg.normalizePhoneNumber(req.Number)
	if err != nil {
		setInvalidNumberResponse(&res, req.Number, err)
		return
	}

	displayLabel := truncateRunes(strings.TrimSpace(req.DisplayLabel), phoneDisplayLabelMaxLen)

	if !p.licenseChecker.SIPOutboundAllowed() {
		p.LogWarn("outbound dialing requires an Enterprise Advanced license", "userID", userID)
		res.Err = "outbound dialing requires an Enterprise Advanced license"
		res.ErrID = errIDSIPLicenseRequired
		res.Code = http.StatusForbidden
		return
	}

	if cfg.EnableSIPOutbound == nil || !*cfg.EnableSIPOutbound {
		res.Err = "outbound dialing is disabled. Enable it in the admin console."
		res.ErrID = errIDOutboundDisabled
		res.Code = http.StatusBadRequest
		return
	}

	trunkID := p.resolveSIPTrunkID(cfg)
	if trunkID == "" {
		res.Err = "outbound dialing is not configured. Check the SIP outbound settings in the admin console."
		res.ErrID = errIDOutboundNotConfigured
		res.Code = http.StatusBadRequest
		return
	}

	if cfg.sipOutboundAllowlistEnabled() && !cfg.isNumberInAllowlist(number) {
		res.Err = "number is not in the outbound calling allowlist"
		res.ErrID = errIDSIPNumberNotAllowed
		res.Code = http.StatusForbidden
		return
	}

	if allowedTeams := cfg.outboundAllowedTeams(); !p.isUserInAllowedTeams(userID, allowedTeams) {
		res.Err = "user is not a member of a team permitted to place outbound calls"
		res.ErrID = errIDSIPTeamNotAllowed
		res.Code = http.StatusForbidden
		return
	}

	if req.TargetUserID != "" {
		err := p.validatePhoneCallTarget(userID, req.TargetUserID)
		switch {
		case errors.Is(err, errInvalidPhoneCallTarget):
			p.LogDebug("handlePhoneCall: rejected target", "err", err.Error(), "userID", userID)
			res.Err = errInvalidPhoneCallTarget.Error()
			res.ErrID = errIDInvalidTarget
			res.Code = http.StatusBadRequest
			return
		case err != nil:
			p.LogError("handlePhoneCall: failed to validate target", "err", err.Error(), "userID", userID)
			res.Err = "Internal server error"
			res.Code = http.StatusInternalServerError
			return
		}
	}

	if cfg.getLiveKitURL() == "" || cfg.LiveKitAPIKey == "" || cfg.LiveKitAPISecret == "" {
		res.Err = errLiveKitNotConfigured.Error()
		res.Code = http.StatusInternalServerError
		return
	}

	botID := p.getBotID()
	if botID == "" {
		res.Err = "bot not initialized"
		res.Code = http.StatusInternalServerError
		return
	}

	// The call is hosted on the user<->bot DM channel. The server resolves it
	// here so the client needs no prior channel lookup.
	dmChannel, appErr := p.API.GetDirectChannel(userID, botID)
	if appErr != nil {
		res.Err = fmt.Errorf("failed to get bot DM channel: %w", appErr).Error()
		res.Code = http.StatusInternalServerError
		return
	}
	channelID := dmChannel.Id

	sessionID := model.NewId()

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handlePhoneCall: failed to lock call", "err", err.Error(), "channelID", channelID)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}
	defer p.unlockCall(channelID)

	// The bot DM only ever hosts the caller's own phone call, so any active call
	// there, whether still connecting (ConfirmedAt == 0) or live, means a call is
	// already in progress. Reusing it would dial the wrong number and leave a
	// redundant SIP leg.
	if state != nil {
		res.Err = "a phone call is already in progress"
		res.ErrID = errIDCallInProgress
		res.Code = http.StatusConflict
		return
	}

	// callsEnabled is intentionally nil: the bot DM channel has no per-channel
	// enable/disable setting, and the SIP config checks above already gate access.
	state, err = p.addUserSession(state, nil, userID, sessionID, channelID, "", authSessionIDFromRequest(r), dmChannel.Type)
	if err != nil {
		if errors.Is(err, errStoreFailure) {
			p.LogError("handlePhoneCall: failed to add user session", "err", err.Error(), "channelID", channelID)
			res.Err = "Internal server error"
			res.Code = http.StatusInternalServerError
			return
		}
		res.Err = err.Error()
		res.Code = http.StatusForbidden
		return
	}

	token, lkURL, err := p.mintLiveKitToken(userID, channelID, sessionID, false)
	if err != nil {
		p.LogError("handlePhoneCall: failed to mint LiveKit token", "err", err.Error(), "channelID", channelID)
		p.rollbackSession(sessionID, state.Call.ID, true)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}

	callID := state.Call.ID

	// Stamp the call as a phone call so the client and any future
	// isPhoneCallChannel checks can key on props.type rather than "DM with the
	// Calls bot". The dial reads the number back from these props.
	state.Call.Props.Type = callTypePhone
	state.Call.Props.PhoneNumber = number
	state.Call.Props.DisplayNumber = req.Number
	state.Call.Props.DisplayLabel = displayLabel
	state.Call.Props.TargetUserID = req.TargetUserID

	// Nothing is dialed here. The dial happens once the caller's session is
	// confirmed (handleLiveKitParticipantJoined), so the phone leg can't exist,
	// or end, before the caller is in the room.
	state.Call.Props.DialSessionID = sessionID
	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("handlePhoneCall: failed to set phone call props", "err", err.Error(), "callID", callID)
		p.rollbackSession(sessionID, callID, true)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}

	// Doubles as the deadline for the caller to connect: it hangs the call up
	// unless, by sipNoAnswerTimeout, the caller has connected and the callee has
	// answered. Cancelled when the call ends.
	p.startSIPNoAnswerTimer(channelID, callID)

	p.LogInfo("phone call session created",
		"callID", callID,
		"channelID", channelID,
		"sessionID", sessionID,
		"userID", userID)

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(phoneCallResponse{
		SessionID: sessionID,
		Token:     token,
		URL:       lkURL,
		BotUserID: p.getBotID(),
		CallID:    callID,
		ChannelID: channelID,
		CallState: state.getClientState(p.getBotID(), userID),
	}); err != nil {
		p.LogError("failed to encode phone-call response", "err", err.Error())
	}
}

// callerConfirmedCallID returns the ID of the active call when userID has a
// confirmed session in it, and "" otherwise.
func callerConfirmedCallID(state *callState, userID string) string {
	if state == nil {
		return ""
	}
	for _, s := range state.sessions {
		if s.UserID == userID && s.ConfirmedAt > 0 {
			return state.Call.ID
		}
	}
	return ""
}

// handleAddPhoneCall dials an external phone number into an existing call. The
// client must already have a live session in the bot DM channel before calling
// this endpoint. Useful for testing and future multi-party dial-in scenarios.
// Returns {call_id, channel_id} without a LiveKit token.
func (p *Plugin) handleAddPhoneCall(w http.ResponseWriter, r *http.Request) {
	var res httpResponse
	defer p.httpAudit("handleAddPhoneCall", &res, w, r)

	userID := r.Header.Get("Mattermost-User-Id")

	var req struct {
		Number string `json:"number"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, requestBodyMaxSizeBytes)).Decode(&req); err != nil {
		res.Err = "invalid request body"
		res.Code = http.StatusBadRequest
		return
	}

	cfg := p.getConfiguration()

	number, err := cfg.normalizePhoneNumber(req.Number)
	if err != nil {
		setInvalidNumberResponse(&res, req.Number, err)
		return
	}

	if !p.licenseChecker.SIPOutboundAllowed() {
		p.LogWarn("outbound dialing requires an Enterprise Advanced license", "userID", userID)
		res.Err = "outbound dialing requires an Enterprise Advanced license"
		res.ErrID = errIDSIPLicenseRequired
		res.Code = http.StatusForbidden
		return
	}

	if cfg.EnableSIPOutbound == nil || !*cfg.EnableSIPOutbound {
		res.Err = "outbound dialing is disabled. Enable it in the admin console."
		res.ErrID = errIDOutboundDisabled
		res.Code = http.StatusBadRequest
		return
	}

	trunkID := p.resolveSIPTrunkID(cfg)
	if trunkID == "" {
		res.Err = "outbound dialing is not configured. Check the SIP outbound settings in the admin console."
		res.ErrID = errIDOutboundNotConfigured
		res.Code = http.StatusBadRequest
		return
	}

	if cfg.sipOutboundAllowlistEnabled() && !cfg.isNumberInAllowlist(number) {
		res.Err = "number is not in the outbound calling allowlist"
		res.ErrID = errIDSIPNumberNotAllowed
		res.Code = http.StatusForbidden
		return
	}

	if allowedTeams := cfg.outboundAllowedTeams(); !p.isUserInAllowedTeams(userID, allowedTeams) {
		res.Err = "user is not a member of a team permitted to place outbound calls"
		res.ErrID = errIDSIPTeamNotAllowed
		res.Code = http.StatusForbidden
		return
	}

	botID := p.getBotID()
	if botID == "" {
		res.Err = "bot not initialized"
		res.Code = http.StatusInternalServerError
		return
	}

	dmChannel, appErr := p.API.GetDirectChannel(userID, botID)
	if appErr != nil {
		res.Err = fmt.Errorf("failed to get bot DM channel: %w", appErr).Error()
		res.Code = http.StatusInternalServerError
		return
	}
	channelID := dmChannel.Id

	// Verify an active call exists and the caller has a confirmed session in it
	// before dialing, so we can return the call_id without a racy post-dial lookup.
	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleAddPhoneCall: failed to lock call", "channelID", channelID, "err", err.Error())
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}
	callID := callerConfirmedCallID(state, userID)
	p.unlockCall(channelID)

	if callID == "" {
		res.Err = "no active call or caller is not in the call"
		res.ErrID = errIDNoActiveCall
		res.Code = http.StatusBadRequest
		return
	}

	info, err := p.createSIPParticipant(trunkID, number, channelID, req.Number)
	if err == nil {
		p.LogInfo("add phone call dialed", "callID", callID, "channelID", channelID, "sipCallID", info.GetSipCallId())
	}
	if err != nil {
		p.LogError("handleAddPhoneCall: failed to create SIP participant",
			"err", err.Error(), "number", number, "channelID", channelID)
		res.Err = "failed to dial number"
		res.ErrID = errIDDialFailed
		res.Code = http.StatusInternalServerError
		return
	}

	// The lock was released for the dial, so the caller may have left or the
	// call may have ended since.
	state, err = p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleAddPhoneCall: failed to re-lock call after SIP dial", "channelID", channelID, "err", err.Error())
		p.hangUpSIPLeg(channelID, info)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}
	stillInCall := callerConfirmedCallID(state, userID) == callID
	p.unlockCall(channelID)

	if !stillInCall {
		p.LogInfo("handleAddPhoneCall: caller left or call ended during SIP dial, hanging up",
			"callID", callID, "channelID", channelID, "sipCallID", info.GetSipCallId())
		p.hangUpSIPLeg(channelID, info)
		res.Err = "no active call or caller is not in the call"
		res.ErrID = errIDNoActiveCall
		res.Code = http.StatusBadRequest
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(map[string]string{
		"call_id":    callID,
		"channel_id": channelID,
	}); err != nil {
		p.LogError("handleAddPhoneCall: failed to encode response", "err", err.Error())
	}
}

// handleConfig returns the client configuration, and cloud license information
// that isn't exposed to clients yet on the webapp
func (p *Plugin) handleConfig(w http.ResponseWriter, r *http.Request) error {
	userID := r.Header.Get("Mattermost-User-Id")
	isAdmin := p.API.HasPermissionTo(userID, model.PermissionManageSystem)

	w.Header().Set("Content-Type", "application/json")

	if isAdmin {
		if err := json.NewEncoder(w).Encode(p.getAdminClientConfig(p.getConfiguration())); err != nil {
			return fmt.Errorf("error encoding config: %w", err)
		}
	} else {
		if err := json.NewEncoder(w).Encode(p.getClientConfig(p.getConfiguration())); err != nil {
			return fmt.Errorf("error encoding config: %w", err)
		}
	}

	return nil
}

// handleEnv returns the config env overrides
func (p *Plugin) handleEnv(w http.ResponseWriter, r *http.Request) error {
	userID := r.Header.Get("Mattermost-User-Id")
	isAdmin := p.API.HasPermissionTo(userID, model.PermissionManageSystem)

	if !isAdmin {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return nil
	}

	w.Header().Set("Content-Type", "application/json")

	p.configurationLock.Lock()
	overrides := maps.Clone(p.configEnvOverrides)
	p.configurationLock.Unlock()

	for _, key := range secretSettingKeys {
		if v, ok := overrides[key]; ok {
			overrides[key] = maskSecret(v)
		}
	}

	if err := json.NewEncoder(w).Encode(overrides); err != nil {
		return fmt.Errorf("error encoding config env overrides: %w", err)
	}

	return nil
}

// getAPILimiter returns the per-user plugin API rate limiter, creating it on
// first use. Static asset routes (/standalone/) are exempted upstream in the
// router middleware, so this limit only governs real API calls.
func (p *Plugin) getAPILimiter(userID string) *rate.Limiter {
	p.apiLimitersMut.RLock()
	limiter := p.apiLimiters[userID]
	p.apiLimitersMut.RUnlock()
	if limiter == nil {
		limiter = rate.NewLimiter(1, 10)
		p.apiLimitersMut.Lock()
		p.apiLimiters[userID] = limiter
		p.apiLimitersMut.Unlock()
	}
	return limiter
}

type ctxKey int

// ctxKeyAuthSessionID keys the Mattermost session id on the request context.
const ctxKeyAuthSessionID ctxKey = iota

// authSessionIDFromRequest returns the Mattermost session backing the request.
// The server supplies it on plugin.Context rather than as a header, so ServeHTTP
// stashes it on the request context for handlers to read.
func authSessionIDFromRequest(r *http.Request) string {
	id, _ := r.Context().Value(ctxKeyAuthSessionID).(string)
	return id
}

func (p *Plugin) ServeHTTP(c *plugin.Context, w http.ResponseWriter, r *http.Request) {
	defer func() {
		if r := recover(); r != nil {
			p.logPanic(r)
		}
	}()

	if c != nil && c.SessionId != "" {
		r = r.WithContext(context.WithValue(r.Context(), ctxKeyAuthSessionID, c.SessionId))
	}

	p.apiRouter.ServeHTTP(w, r)
}

func (p *Plugin) handleGetStats(w http.ResponseWriter) error {
	stats, err := p.store.GetCallsStats()
	if err != nil {
		return fmt.Errorf("failed to get stats from store: %w", err)
	}

	// TODO (MM-58565): consider implementing some caching for heaviest queries.

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(stats); err != nil {
		return fmt.Errorf("failed to marshal: %w", err)
	}

	return nil
}

// errAmbiguousNumber is returned when digits could be read as either a national
// number or one that already carries the country code.
var errAmbiguousNumber = errors.New("ambiguous number")

// setInvalidNumberResponse fills res for a number that normalizePhoneNumber rejected.
func setInvalidNumberResponse(res *httpResponse, raw string, err error) {
	res.Err = "invalid phone number"
	res.ErrID = errIDInvalidNumber
	switch {
	case strings.TrimSpace(raw) == "":
		res.Err = "number is required"
	case errors.Is(err, errAmbiguousNumber):
		res.Err = err.Error()
		res.ErrID = errIDAmbiguousNumber
	}
	res.Code = http.StatusBadRequest
}

// maxE164Digits is the maximum number of digits in an E.164 number.
const maxE164Digits = 15

// minPhoneDigits is the minimum number of digits accepted for a dialed number that is not an extension.
const minPhoneDigits = 7

// nanpNationalDigits is the length of a North American national number.
const nanpNationalDigits = 10

// normalizePhoneNumber strips formatting from a phone number (and any "tel:"
// prefix) and applies the trunk's dialing rules. It returns an error for input
// that cannot be normalized rather than a best-effort guess. Rules, in order:
//
//   - "+"-prefixed numbers are taken as E.164 and returned unchanged.
//   - At most extensionMaxDigits digits: dialed as-is (PBX extension).
//   - Empty defaultCountryCode: digits pass through with no '+'.
//   - Code "1": 11 digits starting with 1 get only '+'; 10 digits get "+1".
//   - Other codes: the code is prepended; digits beginning with the code or a
//     0 (a possible trunk prefix) are rejected as ambiguous.
//
// A defaultCountryCode of "1" requires exactly 10 national digits (or 11 with
// the leading 1). For any other code, digits that begin with the code are
// rejected as ambiguous; international numbers need an explicit '+'. Examples
// with defaultCountryCode "1":
//
//	"1-781-307-8753"    -> "+17813078753"
//	"(555) 123-4567"    -> "+15551234567"
//	"tel:+17813078753"  -> "+17813078753"
func normalizePhoneNumber(raw string, defaultCountryCode string, extensionMaxDigits int) (string, error) {
	s := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(raw), "tel:"))

	var b strings.Builder
	for i, c := range s {
		if (c == '+' && i == 0) || (c >= '0' && c <= '9') {
			b.WriteRune(c)
		}
	}

	num := b.String()
	digits := strings.TrimPrefix(num, "+")
	if digits == "" {
		return "", errors.New("no digits")
	}
	if len(digits) > maxE164Digits {
		return "", errors.New("too many digits")
	}

	if strings.HasPrefix(num, "+") {
		if len(digits) < minPhoneDigits {
			return "", errors.New("too few digits")
		}
		return num, nil
	}

	if extensionMaxDigits > 0 && len(digits) <= extensionMaxDigits {
		return digits, nil
	}

	if len(digits) < minPhoneDigits {
		return "", errors.New("too few digits")
	}

	if defaultCountryCode == "" {
		return digits, nil
	}

	cc := defaultCountryCode
	if cc == "1" {
		switch {
		case len(digits) == nanpNationalDigits:
			return "+1" + digits, nil
		case len(digits) == nanpNationalDigits+1 && digits[0] == '1':
			return "+" + digits, nil
		}
		return "", errors.New("not a valid national number for country code 1")
	}

	// Other country codes have variable national number lengths, so there is no
	// reliable way to tell a leading copy of the code from a national number that
	// happens to start with the same digits. Without a '+', input is national;
	// ambiguous input is rejected rather than guessed.
	const minNationalDigits = 6
	// A leading 0 is a trunk prefix to drop in many countries (UK) but part of the
	// number in others (Italy). Without a per-country table we can't tell which, so
	// reject it; valid numbers like Italian landlines must be entered with a '+'.
	if strings.HasPrefix(digits, cc) || digits[0] == '0' {
		return "", fmt.Errorf("%w for country code %s: use a leading + for international numbers", errAmbiguousNumber, cc)
	}
	if len(digits)+len(cc) > maxE164Digits || len(digits) < minNationalDigits {
		return "", fmt.Errorf("not a valid national number for country code %s", cc)
	}
	return "+" + cc + digits, nil
}

func truncateRunes(s string, maxLen int) string {
	if utf8.RuneCountInString(s) <= maxLen {
		return s
	}
	return string([]rune(s)[:maxLen])
}

// validatePhoneCallTarget checks that the user a phone call is attributed to is
// someone the caller could legitimately be calling: a real, active, non-bot
// user other than the caller who shares a team with them. The dialed number is
// deliberately not matched against the target's profile. Rejections wrap
// errInvalidPhoneCallTarget; any other error is a failed lookup.
func (p *Plugin) validatePhoneCallTarget(callerID, targetID string) error {
	if !model.IsValidId(targetID) {
		return fmt.Errorf("%w: malformed id", errInvalidPhoneCallTarget)
	}
	if targetID == callerID {
		return fmt.Errorf("%w: target is the caller", errInvalidPhoneCallTarget)
	}

	target, appErr := p.API.GetUser(targetID)
	if appErr != nil {
		return fmt.Errorf("%w: not found", errInvalidPhoneCallTarget)
	}
	if target.IsBot || target.DeleteAt > 0 {
		return fmt.Errorf("%w: bot or deactivated", errInvalidPhoneCallTarget)
	}

	callerTeams, appErr := p.API.GetTeamsForUser(callerID)
	if appErr != nil {
		return fmt.Errorf("failed to get caller teams: %w", appErr)
	}
	targetTeams, appErr := p.API.GetTeamsForUser(targetID)
	if appErr != nil {
		return fmt.Errorf("failed to get target teams: %w", appErr)
	}
	callerTeamIDs := make(map[string]struct{}, len(callerTeams))
	for _, team := range callerTeams {
		callerTeamIDs[team.Id] = struct{}{}
	}
	for _, team := range targetTeams {
		if _, ok := callerTeamIDs[team.Id]; ok {
			return nil
		}
	}
	return fmt.Errorf("%w: no shared team", errInvalidPhoneCallTarget)
}

// isPhoneCallChannel reports whether the channel is a DM with the Calls bot,
// i.e. an outbound phone-call container rather than a regular channel (where a
// SIP participant would be an inbound dial-in guest).
func (p *Plugin) isPhoneCallChannel(channelID string) bool {
	botID := p.getBotID()
	if botID == "" {
		return false
	}

	channel, appErr := p.API.GetChannel(channelID)
	if appErr != nil {
		p.LogError("isPhoneCallChannel: failed to get channel", "channelID", channelID, "err", appErr.Error())
		return false
	}
	return p.isPhoneCallChannelFromChannel(channel)
}

// isPhoneCallChannelFromChannel is isPhoneCallChannel for callers that already
// hold the channel object, avoiding the redundant GetChannel DB call.
func (p *Plugin) isPhoneCallChannelFromChannel(channel *model.Channel) bool {
	if channel.Type != model.ChannelTypeDirect {
		return false
	}

	botID := p.getBotID()
	if botID == "" {
		return false
	}

	members, appErr := p.API.GetChannelMembers(channel.Id, 0, 10)
	if appErr != nil {
		p.LogError("isPhoneCallChannel: failed to get channel members", "channelID", channel.Id, "err", appErr.Error())
		return false
	}
	for _, m := range members {
		if m.UserId == botID {
			return true
		}
	}
	return false
}

func (p *Plugin) handleLiveKitWebhook(w http.ResponseWriter, r *http.Request) {
	cfg := p.getConfiguration()
	if cfg.LiveKitAPIKey == "" || cfg.LiveKitAPISecret == "" {
		p.LogError("handleLiveKitWebhook: LiveKit not configured")
		http.Error(w, "LiveKit is not configured", http.StatusServiceUnavailable)
		return
	}

	event, err := webhook.ReceiveWebhookEvent(r, auth.NewSimpleKeyProvider(cfg.LiveKitAPIKey, cfg.LiveKitAPISecret))
	if err != nil {
		p.LogError("handleLiveKitWebhook: failed to verify webhook", "err", err.Error())
		p.recordDiagBadSignature()
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	// Log every received webhook event at INFO regardless of whether the plugin
	// acts on it, so the forensic audit trail is complete. LiveKit webhook
	// delivery is at-least-once and not order-guaranteed (events are retried),
	// so these logs may contain occasional duplicate or slightly out-of-order
	// events — a retry should not be misread as a distinct event. See MM-69216.
	fields := []any{
		"event", event.GetEvent(),
		"channelID", event.GetRoom().GetName(),
		"nodeID", p.nodeID,
	}
	if participant := event.GetParticipant(); participant != nil {
		fields = append(fields, "identity", participant.GetIdentity(), "sid", participant.GetSid())
		// The disconnect reason (CLIENT_INITIATED, DUPLICATE_IDENTITY,
		// ROOM_DELETED, SERVER_SHUTDOWN, ...) is the highest-value field for
		// explaining a failed teardown.
		if event.GetEvent() == webhook.EventParticipantLeft || event.GetEvent() == webhook.EventParticipantConnectionAborted {
			fields = append(fields, "disconnectReason", participant.GetDisconnectReason().String())
		}
	}
	p.LogInfo("handleLiveKitWebhook: received event", fields...)

	// /call diag probe rooms are not real calls; record and stop.
	if _, ok := parseSelftestRoom(event.GetRoom().GetName()); ok {
		p.recordDiagWebhook(event)
		w.WriteHeader(http.StatusOK)
		return
	}

	switch event.GetEvent() {
	case webhook.EventParticipantJoined:
		p.handleLiveKitSIPParticipantJoined(event)
		p.handleLiveKitParticipantJoined(event)
	case webhook.EventParticipantLeft:
		p.handleLiveKitSIPParticipantLeft(event)
		p.handleLiveKitParticipantLeft(event)
	case webhook.EventParticipantConnectionAborted:
		p.handleLiveKitSIPParticipantConnectionAborted(event)
	case webhook.EventRoomFinished:
		p.handleLiveKitRoomFinished(event)
	case webhook.EventTrackPublished:
		p.handleLiveKitTrackPublished(event)
	case webhook.EventTrackUnpublished:
		p.handleLiveKitTrackUnpublished(event)
	}

	w.WriteHeader(http.StatusOK)
}

func (p *Plugin) handleLiveKitSIPParticipantJoined(event *livekit.WebhookEvent) {
	participant := event.GetParticipant()
	if participant == nil || participant.Kind != livekit.ParticipantInfo_SIP {
		return
	}

	channelID := event.GetRoom().GetName()
	if channelID == "" {
		p.LogError("handleLiveKitSIPParticipantJoined: empty room name")
		return
	}

	sid := participant.Sid
	identity := participant.Identity

	p.LogDebug("handleLiveKitSIPParticipantJoined: SIP participant joined",
		"channelID", channelID, "sid", sid, "identity", identity)

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitSIPParticipantJoined: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil {
		p.LogDebug("handleLiveKitSIPParticipantJoined: no active call", "channelID", channelID)
		return
	}

	if state.Call.EndAt > 0 {
		p.LogDebug("handleLiveKitSIPParticipantJoined: call has ended", "channelID", channelID)
		return
	}

	if _, exists := state.sessions[sid]; exists {
		p.LogDebug("handleLiveKitSIPParticipantJoined: SIP session already exists", "channelID", channelID, "sid", sid)
		return
	}

	session := &public.CallSession{
		ID:               sid,
		CallID:           state.Call.ID,
		UserID:           identity,
		JoinAt:           time.Now().UnixMilli(),
		ConfirmedAt:      time.Now().UnixMilli(),
		IsSIPParticipant: true,
	}
	state.sessions[sid] = session

	// Compute the host change now (while sessions includes the new SIP participant)
	// but defer applying it until after the DB write so a CreateCallSession failure
	// cannot leave state.Call.Props.Hosts inconsistent with the DB.
	newHostID := state.getHostID(p.getBotID())
	hostChanged := newHostID != state.Call.GetHostID()

	if err := p.store.CreateCallSession(session); err != nil {
		p.LogError("handleLiveKitSIPParticipantJoined: failed to create call session",
			"channelID", channelID, "err", err.Error())
		delete(state.sessions, sid)
		return
	}

	// Record the SIP participant in the audit as a "phone" identity. This handler
	// runs for every SIP join: the callee of an outbound phone call (the human
	// caller was already recorded via addUserSession) and inbound SIP participants,
	// which otherwise never appear in calls_v2_participants. The identity is the E.164
	// number, derived from the participant identity ("sip:" + E.164, set by the
	// outbound dial); for an outbound call it's cross-checked against
	// Props.PhoneNumber. Leave is left to the call-end backstop, matching how SIP
	// leaves are handled everywhere else. Non-fatal: a failure is logged, like the
	// other audit writes.
	number := strings.TrimPrefix(identity, "sip:")
	if number == "" {
		// No usable identity to key the row on (identity is part of the primary
		// key); skip rather than write a blank-identity junk row.
		p.LogWarn("handleLiveKitSIPParticipantJoined: empty SIP identity, skipping audit record",
			"channelID", channelID, "identity", identity)
	} else {
		if propsNumber := state.Call.Props.PhoneNumber; propsNumber != "" && number != propsNumber {
			p.LogWarn("handleLiveKitSIPParticipantJoined: SIP identity number differs from call's PhoneNumber",
				"channelID", channelID, "identityNumber", number, "propsNumber", propsNumber)
		}
		if err := p.store.RecordParticipantJoin(state.Call.ID, public.IdentityTypePhone, number, session.JoinAt); err != nil {
			p.LogError("calls audit: failed to record SIP participant join",
				"channelID", channelID, "number", number, "err", err.Error())
		}
	}

	if hostChanged {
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

	p.markCallDirtyOnFirstParticipant(state, channelID)

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("handleLiveKitSIPParticipantJoined: failed to update call",
			"channelID", channelID, "err", err.Error())
	}

	p.publishWebSocketEvent(wsEventUserJoined, map[string]interface{}{
		"user_id":            identity,
		"session_id":         sid,
		"is_sip_participant": true,
	}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
}

func (p *Plugin) handleLiveKitSIPParticipantLeft(event *livekit.WebhookEvent) {
	participant := event.GetParticipant()
	if participant == nil || participant.Kind != livekit.ParticipantInfo_SIP {
		return
	}

	channelID := event.GetRoom().GetName()
	if channelID == "" {
		p.LogError("handleLiveKitSIPParticipantLeft: empty room name")
		return
	}

	sid := participant.Sid
	identity := participant.Identity

	p.LogDebug("handleLiveKitSIPParticipantLeft: SIP participant left",
		"channelID", channelID, "sid", sid, "identity", identity,
		"disconnectReason", participant.GetDisconnectReason().String(),
		"callStatus", participant.GetAttributes()[livekit.AttrSIPCallStatus])

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitSIPParticipantLeft: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil {
		p.LogDebug("handleLiveKitSIPParticipantLeft: no active call", "channelID", channelID)
		return
	}

	if _, exists := state.sessions[sid]; !exists {
		p.LogDebug("handleLiveKitSIPParticipantLeft: SIP session not found (idempotent)", "channelID", channelID, "sid", sid)
		return
	}

	if err := p.store.DeleteCallSession(sid); err != nil {
		p.LogError("handleLiveKitSIPParticipantLeft: failed to delete call session",
			"channelID", channelID, "err", err.Error())
		return
	}
	delete(state.sessions, sid)

	// Outbound phone calls live in the user<->bot DM channel. When the last SIP
	// participant hangs up, end the call so the remaining MM user is dropped too.
	if !sipParticipantsRemain(state.sessions) && p.isPhoneCallChannel(channelID) {
		p.endPhoneCallFromSIPLeg(state, channelID, participant, false)
		return
	}

	if state.Call.GetHostID() == identity && len(state.sessions) > 0 {
		if newHostID := state.getHostID(p.getBotID()); newHostID != identity {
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

	if err := p.store.UpdateCall(&state.Call); err != nil {
		p.LogError("handleLiveKitSIPParticipantLeft: failed to update call",
			"channelID", channelID, "err", err.Error())
	}

	p.publishWebSocketEvent(wsEventUserLeft, map[string]interface{}{
		"user_id":    identity,
		"session_id": sid,
	}, &WebSocketBroadcast{ChannelID: channelID, ReliableClusterSend: true})
}

// endPhoneCallFromSIPLeg ends an outbound phone call once its SIP leg is gone,
// recording why the leg ended. The caller must hold the call lock.
//
// A leg that never connected and has no explanatory disconnect reason is reported
// as failed, not as a normal hangup.
func (p *Plugin) endPhoneCallFromSIPLeg(state *callState, channelID string, participant *livekit.ParticipantInfo, neverConnected bool) {
	p.LogInfo("endPhoneCallFromSIPLeg: SIP leg ended phone call, ending call",
		"channelID", channelID, "callID", state.Call.ID,
		"disconnectReason", participant.GetDisconnectReason().String(),
		"callStatus", participant.GetAttributes()[livekit.AttrSIPCallStatus])

	// Tear down the media room so the MM user's client disconnects, mirroring
	// the host-end path; clients also get wsEventCallEnd as a fallback.
	// livekitDeleteRoom is a network call; run it outside the call lock to
	// avoid holding the lock for up to the API timeout.
	go func() {
		if err := p.livekitDeleteRoom(channelID); err != nil && !errors.Is(err, errLiveKitNotConfigured) {
			p.LogError("endPhoneCallFromSIPLeg: failed to delete LiveKit room",
				"channelID", channelID, "err", err.Error())
		}
	}()

	p.cancelSIPNoAnswerTimer(channelID)

	answered := participant.GetAttributes()[livekit.AttrSIPCallStatus] == sipCallStatusActive
	endReason := phoneLegEndReason(participant.GetDisconnectReason(), answered)
	if neverConnected && endReason == callEndReasonNormal {
		endReason = callEndReasonFailed
	}
	p.publishCallEnd(channelID, state.Call.ID, endReason)

	if err := p.cleanCallState(&state.Call, "sip_hangup", endReason); err != nil {
		p.LogError("endPhoneCallFromSIPLeg: failed to clean call state",
			"channelID", channelID, "err", err.Error())
	}
}

// handleLiveKitSIPParticipantConnectionAborted covers a SIP leg torn down before
// its media connection was established, e.g. an instantly refused call. LiveKit
// sends participant_connection_aborted for it instead of participant_joined and
// participant_left, so no session exists and the left handler never ends the
// call. Without this the call rings until the no-answer timer fires.
func (p *Plugin) handleLiveKitSIPParticipantConnectionAborted(event *livekit.WebhookEvent) {
	participant := event.GetParticipant()
	if participant == nil || participant.Kind != livekit.ParticipantInfo_SIP {
		return
	}

	channelID := event.GetRoom().GetName()
	if channelID == "" {
		p.LogError("handleLiveKitSIPParticipantConnectionAborted: empty room name")
		return
	}

	state, err := p.lockCallReturnState(channelID)
	if err != nil {
		p.LogError("handleLiveKitSIPParticipantConnectionAborted: failed to lock call", "channelID", channelID, "err", err.Error())
		return
	}
	defer p.unlockCall(channelID)

	if state == nil || state.Call.EndAt > 0 {
		p.LogDebug("handleLiveKitSIPParticipantConnectionAborted: no active call", "channelID", channelID)
		return
	}

	// A joined leg is handled by the left webhook.
	if _, exists := state.sessions[participant.Sid]; exists {
		return
	}

	// The bot DM room is reused across calls, so a late event for an earlier
	// dial must not end the current call.
	number := state.Call.Props.PhoneNumber
	if number == "" || participant.Identity != "sip:"+number {
		p.LogDebug("handleLiveKitSIPParticipantConnectionAborted: not the current call's SIP leg",
			"channelID", channelID, "identity", participant.Identity)
		return
	}

	if sipParticipantsRemain(state.sessions) || !p.isPhoneCallChannel(channelID) {
		return
	}

	p.endPhoneCallFromSIPLeg(state, channelID, participant, true)
}

func (p *Plugin) handleUploadLogsToBot(w http.ResponseWriter, r *http.Request) {
	userID := r.Header.Get("Mattermost-User-Id")
	if userID == "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	var req struct {
		Logs      string `json:"logs"`
		ChannelID string `json:"channel_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, logsUploadMaxSizeBytes)).Decode(&req); err != nil {
		http.Error(w, "Invalid request body", http.StatusBadRequest)
		return
	}

	if !model.IsValidId(req.ChannelID) {
		http.Error(w, "Invalid channel_id", http.StatusBadRequest)
		return
	}

	// Confirm the requester is a member of the channel they want the
	// confirmation posted to, then resolve the team server-side. The client is
	// not trusted to supply a team: a regular channel carries its own TeamId,
	// and DM/GM channels (which have none) fall back to any team the user
	// belongs to, since the permalink only needs a team the user can access.
	if _, appErr := p.API.GetChannelMember(req.ChannelID, userID); appErr != nil {
		http.Error(w, "Not a member of the channel", http.StatusForbidden)
		return
	}

	channel, appErr := p.API.GetChannel(req.ChannelID)
	if appErr != nil {
		http.Error(w, fmt.Sprintf("Failed to get channel: %s", appErr.Error()), http.StatusInternalServerError)
		return
	}

	teamID := channel.TeamId
	if teamID == "" {
		teams, appErr := p.API.GetTeamsForUser(userID)
		if appErr != nil {
			http.Error(w, fmt.Sprintf("Failed to get teams: %s", appErr.Error()), http.StatusInternalServerError)
			return
		}
		if len(teams) == 0 {
			http.Error(w, "User is not a member of any team", http.StatusForbidden)
			return
		}
		teamID = teams[0].Id
	}

	botID := p.getBotID()
	if botID == "" {
		http.Error(w, "Bot user not available", http.StatusInternalServerError)
		return
	}

	dmChannel, appErr := p.API.GetDirectChannel(userID, botID)
	if appErr != nil {
		http.Error(w, fmt.Sprintf("Failed to get DM channel: %s", appErr.Error()), http.StatusInternalServerError)
		return
	}

	filename := fmt.Sprintf("call_logs_%s.txt", time.Now().UTC().Format("2006-01-02T15-04-05Z"))

	fileInfo, appErr := p.API.UploadFile([]byte(req.Logs), dmChannel.Id, filename)
	if appErr != nil {
		http.Error(w, fmt.Sprintf("Failed to upload file: %s", appErr.Error()), http.StatusInternalServerError)
		return
	}

	post, appErr := p.API.CreatePost(&model.Post{
		UserId:    botID,
		ChannelId: dmChannel.Id,
		FileIds:   []string{fileInfo.Id},
	})
	if appErr != nil {
		http.Error(w, fmt.Sprintf("Failed to create post: %s", appErr.Error()), http.StatusInternalServerError)
		return
	}

	team, appErr := p.API.GetTeam(teamID)
	if appErr != nil {
		http.Error(w, fmt.Sprintf("Failed to get team: %s", appErr.Error()), http.StatusInternalServerError)
		return
	}

	siteURL := p.API.GetConfig().ServiceSettings.SiteURL
	if siteURL == nil || *siteURL == "" {
		http.Error(w, "Site URL not configured", http.StatusInternalServerError)
		return
	}

	permalink := fmt.Sprintf("%s/%s/pl/%s", *siteURL, team.Name, post.Id)
	p.API.SendEphemeralPost(userID, &model.Post{
		ChannelId: req.ChannelID,
		Message:   fmt.Sprintf("Call logs uploaded — [view in your @calls DM](%s)", permalink),
	})

	w.Header().Set("Content-Type", "application/json")
	if _, err := w.Write([]byte("{}")); err != nil {
		p.LogError("failed to write logs upload response", "error", err.Error())
	}
}

// livekitSessionResponse is returned by handleCreateLiveKitSession. It carries
// everything a client needs to join in a single round trip, so no follow-up
// fetch is required (and no read-replica lag can hide the just-written session).
type livekitSessionResponse struct {
	SessionID string `json:"session_id"`
	Token     string `json:"token"`
	URL       string `json:"url"`
	// BotUserID is the recorder/transcriber bot's user ID. It is global,
	// immutable state that clients use to verify the sender of caption data
	// messages.
	BotUserID string           `json:"bot_user_id"`
	CallState *CallStateClient `json:"call_state"`
}

// handleCreateLiveKitSession mints a call session and its LiveKit token in one
// step: it creates the CallSession row — and the call itself, if this is the
// first joiner — then returns the session id, token and call state.
//
// The session id is server-minted here rather than derived from a WebSocket
// connection, which is what lets a client join with no Calls WebSocket at all.
// The row starts unconfirmed (ConfirmedAt == 0): it becomes visible to the
// channel only once LiveKit reports the participant connected, so a token that
// is minted but never used leaves nothing in the participant list.
func (p *Plugin) handleCreateLiveKitSession(w http.ResponseWriter, r *http.Request) {
	var res httpResponse
	defer p.httpAudit("handleCreateLiveKitSession", &res, w, r)

	userID := r.Header.Get("Mattermost-User-Id")

	var req struct {
		ChannelID string `json:"channel_id"`
		Title     string `json:"title"`
		ThreadID  string `json:"thread_id"`
		JobID     string `json:"job_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, requestBodyMaxSizeBytes)).Decode(&req); err != nil {
		res.Err = "invalid request body"
		res.Code = http.StatusBadRequest
		return
	}
	if req.ChannelID == "" {
		res.Err = "channel_id is required"
		res.Code = http.StatusBadRequest
		return
	}

	channel, code, err := p.validateCallJoin(userID, req.ChannelID, req.ThreadID, req.JobID)
	if err != nil {
		res.Err = err.Error()
		res.Code = code
		return
	}

	callsChannel, err := p.store.GetCallsChannel(req.ChannelID, db.GetCallsChannelOpts{})
	if err != nil && !errors.Is(err, db.ErrNotFound) {
		p.LogError("failed to get calls channel", "err", err.Error(), "channelID", req.ChannelID)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}
	var callsEnabled *bool
	if callsChannel != nil {
		callsEnabled = model.NewPointer(callsChannel.Enabled)
	}

	// Check LiveKit is configured before writing anything. Minting happens after
	// the session is persisted, and an unconfigured deployment would otherwise
	// leave a pending call and session behind on every join attempt.
	if cfg := p.getConfiguration(); cfg.getLiveKitURL() == "" || cfg.LiveKitAPIKey == "" || cfg.LiveKitAPISecret == "" {
		res.Err = errLiveKitNotConfigured.Error()
		res.Code = http.StatusInternalServerError
		return
	}

	sessionID := model.NewId()

	state, err := p.lockCallReturnState(req.ChannelID)
	if err != nil {
		p.LogError("failed to lock call", "err", err.Error(), "channelID", req.ChannelID)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}
	defer p.unlockCall(req.ChannelID)

	// Whether this request is the first joiner, and so owns the call row for
	// rollback purposes below.
	createdCall := state == nil

	// Desktop phone-call path: /phone-call already created a session for this
	// user (unconfirmed, ConfirmedAt == 0) and minted a token that was discarded
	// by the main window. The widget calling /livekit-token is the same user
	// arriving via a separate Electron window — reuse the existing session rather
	// than creating a duplicate.
	if state != nil && state.Call.Props.Type == "phone" {
		for _, existing := range state.sessions {
			if existing.UserID == userID && existing.ConfirmedAt == 0 {
				token, lkURL, err := p.mintLiveKitToken(userID, req.ChannelID, existing.ID, false)
				if err != nil {
					p.LogError("handleCreateLiveKitSession: failed to re-mint token for phone call session",
						"err", err.Error(), "channelID", req.ChannelID, "sessionID", existing.ID)
					res.Err = "Internal server error"
					res.Code = http.StatusInternalServerError
					return
				}
				p.LogInfo("livekit session reused for phone call",
					"callID", state.Call.ID,
					"channelID", req.ChannelID,
					"sessionID", existing.ID,
					"userID", userID,
					"nodeID", p.nodeID)
				w.Header().Set("Content-Type", "application/json")
				if err := json.NewEncoder(w).Encode(livekitSessionResponse{
					SessionID: existing.ID,
					Token:     token,
					URL:       lkURL,
					BotUserID: p.getBotID(),
					CallState: state.getClientState(p.getBotID(), userID),
				}); err != nil {
					p.LogError("failed to encode LiveKit session response", "err", err.Error())
				}
				return
			}
		}
	}

	state, err = p.addUserSession(state, callsEnabled, userID, sessionID, req.ChannelID, req.JobID, authSessionIDFromRequest(r), channel.Type)
	if err != nil {
		// Persistence failures are ours, not the caller's; only join denials are 403.
		if errors.Is(err, errStoreFailure) {
			p.LogError("failed to add user session", "err", err.Error(), "channelID", req.ChannelID)
			res.Err = "Internal server error"
			res.Code = http.StatusInternalServerError
			return
		}
		res.Err = err.Error()
		res.Code = http.StatusForbidden
		return
	}

	allowCamera := p.getConfiguration().cameraAllowed(channel.Type, state.Call.Props.Type)
	token, lkURL, err := p.mintLiveKitToken(userID, req.ChannelID, sessionID, allowCamera)
	if err != nil {
		p.LogError("failed to mint LiveKit token", "err", err.Error(), "channelID", req.ChannelID)
		p.rollbackSession(sessionID, state.Call.ID, createdCall)
		res.Err = "Internal server error"
		res.Code = http.StatusInternalServerError
		return
	}

	// The call-started post, the ringing deadline and the call_start broadcast are
	// owed to observers and to the caller's own UI, none of which are in the
	// LiveKit room, so they cannot wait on a participant_joined webhook. This is
	// also the only place that still holds the title.
	// Keyed on being the first session rather than on createdCall: an active call
	// whose sessions were all reaped would otherwise never announce.
	if len(state.sessions) == 1 {
		p.announceCallStarted(state, userID, req.ChannelID, req.Title, req.ThreadID, channel.Type)
	}

	p.cancelDMNoAnswerTimerIfAnswered(state, userID, req.ChannelID, channel.Type)

	p.LogInfo("livekit session created",
		"callID", state.Call.ID,
		"channelID", req.ChannelID,
		"sessionID", sessionID,
		"userID", userID,
		"nodeID", p.nodeID)

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(livekitSessionResponse{
		SessionID: sessionID,
		Token:     token,
		URL:       lkURL,
		BotUserID: p.getBotID(),
		CallState: state.getClientState(p.getBotID(), userID),
	}); err != nil {
		p.LogError("failed to encode LiveKit session response", "err", err.Error())
	}
}

// validateCallJoin runs the channel-level checks required before a user may join
// a call: channel permission, archived channel, thread validity, and the bot's
// job requirement. It returns the channel and, on failure, the HTTP status to
// report.
//
// This mirrors the checks in handleJoin. The duplication is deliberate and
// short-lived: handleJoin goes away with the Calls WebSocket (MM-69502), and
// keeping the paths separate until then avoids changing the live WebSocket join.
func (p *Plugin) validateCallJoin(userID, channelID, threadID, jobID string) (*model.Channel, int, error) {
	if !(p.isBot(userID) || p.API.HasPermissionToChannel(userID, channelID, model.PermissionCreatePost)) {
		return nil, http.StatusForbidden, fmt.Errorf("forbidden")
	}

	if userID == p.getBotID() && jobID == "" {
		return nil, http.StatusBadRequest, fmt.Errorf("job_id should not be empty for bot connections")
	}

	channel, appErr := p.API.GetChannel(channelID)
	if appErr != nil {
		return nil, http.StatusInternalServerError, appErr
	}
	if channel.DeleteAt > 0 {
		return nil, http.StatusBadRequest, fmt.Errorf("cannot join call in archived channel")
	}

	if threadID != "" {
		post, appErr := p.API.GetPost(threadID)
		if appErr != nil {
			return nil, http.StatusInternalServerError, appErr
		}
		if post.ChannelId != channelID {
			return nil, http.StatusForbidden, fmt.Errorf("forbidden")
		}
		if post.DeleteAt > 0 {
			return nil, http.StatusBadRequest, fmt.Errorf("cannot attach call to deleted thread")
		}
		if post.RootId != "" {
			return nil, http.StatusBadRequest, fmt.Errorf("thread is not a root post")
		}
	}

	return channel, http.StatusOK, nil
}
