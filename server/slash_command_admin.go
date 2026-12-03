// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	"github.com/mattermost/mattermost/server/public/model"
)

var errAdminOnlyCommand = errors.New("this command is only available to system admins")

func (p *Plugin) checkAdminCommand(userID string) error {
	if !p.API.HasPermissionTo(userID, model.PermissionManageSystem) {
		return errAdminOnlyCommand
	}
	return nil
}

// activeParticipantCount returns the number of distinct users currently in the call.
// Props.Participants can't be used: it also includes users who already left.
func (p *Plugin) activeParticipantCount(call *public.Call) (int, error) {
	sessions, err := p.store.GetCallSessions(call.ID, db.GetCallSessionOpts{FromWriter: true})
	if err != nil {
		return 0, err
	}
	users := make(map[string]struct{}, len(sessions))
	for _, session := range sessions {
		users[session.UserID] = struct{}{}
	}
	return len(users), nil
}

var tableCellEscaper = strings.NewReplacer("|", `\|`, "\n", " ")

func escapeTableCell(s string) string {
	return tableCellEscaper.Replace(s)
}

func (p *Plugin) describeCall(call *public.Call) string {
	name, team := call.ChannelID, ""
	if ch, appErr := p.API.GetChannel(call.ChannelID); appErr == nil {
		name = ch.DisplayName
		if name == "" {
			name = ch.Name
		}
		if ch.TeamId != "" {
			if t, appErr := p.API.GetTeam(ch.TeamId); appErr == nil {
				team = t.Name
			}
		}
	}
	if team == "" {
		team = "-"
	}
	count := "?"
	if n, err := p.activeParticipantCount(call); err != nil {
		p.LogError("list-all: failed to get call sessions", "err", err.Error(), "callID", call.ID)
	} else {
		count = strconv.Itoa(n)
	}
	return fmt.Sprintf("| %s | %s | %s | %s | %s |",
		escapeTableCell(name), escapeTableCell(team), call.ChannelID,
		time.UnixMilli(call.StartAt).UTC().Format(time.RFC3339),
		count)
}

func (p *Plugin) handleListAllCommand(args *model.CommandArgs) (*model.CommandResponse, error) {
	if err := p.checkAdminCommand(args.UserId); err != nil {
		return nil, err
	}

	calls, err := p.store.GetAllActiveCalls(db.GetCallOpts{FromWriter: true})
	if err != nil {
		return nil, fmt.Errorf("failed to get active calls: %w", err)
	}

	text := "No active calls."
	if len(calls) > 0 {
		var sb strings.Builder
		fmt.Fprintf(&sb, "%d active call(s):\n\n", len(calls))
		sb.WriteString("| Channel | Team | Channel ID | Started (UTC) | Participants |\n|:--|:--|:--|:--|--:|\n")
		for _, call := range calls {
			sb.WriteString(p.describeCall(call) + "\n")
		}
		text = sb.String()
	}

	return &model.CommandResponse{ResponseType: model.CommandResponseTypeEphemeral, Text: text}, nil
}

// handleEndAllCommand ends every active call through hostEnd, which cleans up the
// call state under the per-channel lock and deletes the LiveKit room so
// participants are disconnected.
func (p *Plugin) handleEndAllCommand(args *model.CommandArgs) (*model.CommandResponse, error) {
	if err := p.checkAdminCommand(args.UserId); err != nil {
		return nil, err
	}

	calls, err := p.store.GetAllActiveCalls(db.GetCallOpts{FromWriter: true})
	if err != nil {
		return nil, fmt.Errorf("failed to get active calls: %w", err)
	}

	var ended, failed, roomFailed []string
	for _, call := range calls {
		roomDeleted, err := p.hostEndCall(args.UserId, call.ChannelID, call.ID)
		// The call already ended (or was replaced) since the list was read.
		if errors.Is(err, ErrNoCallOngoing) || errors.Is(err, ErrCallMismatch) {
			continue
		}
		if err != nil {
			p.LogError("end-all: failed to end call", "err", err.Error(), "callID", call.ID, "channelID", call.ChannelID)
			failed = append(failed, call.ChannelID)
			continue
		}
		ended = append(ended, call.ChannelID)
		if !roomDeleted {
			roomFailed = append(roomFailed, call.ChannelID)
		}
	}

	text := fmt.Sprintf("Ended %d call(s).", len(ended))
	if len(ended) > 0 {
		text += " Channels: " + strings.Join(ended, ", ")
	}
	if len(roomFailed) > 0 {
		text += fmt.Sprintf("\nCall state was cleaned up but the LiveKit room could not be deleted for %d call(s), participants may still be connected: %s", len(roomFailed), strings.Join(roomFailed, ", "))
	}
	if len(failed) > 0 {
		text += fmt.Sprintf("\nFailed to end %d call(s): %s", len(failed), strings.Join(failed, ", "))
	}

	return &model.CommandResponse{ResponseType: model.CommandResponseTypeEphemeral, Text: text}, nil
}
