// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
)

const (
	rootCommandTrigger      = "call"
	startCommandTrigger     = "start"
	joinCommandTrigger      = "join"
	leaveCommandTrigger     = "leave"
	linkCommandTrigger      = "link"
	dialCommandTrigger      = "dial"
	statsCommandTrigger     = "stats"
	endCommandTrigger       = "end"
	recordingCommandTrigger = "recording"
	hostCommandTrigger      = "host"
	logsCommandTrigger      = "logs"
	auditCommandTrigger     = "audit"
	listAllCommandTrigger   = "list-all"
	endAllCommandTrigger    = "end-all"
)

var subCommands = []string{
	startCommandTrigger,
	joinCommandTrigger,
	leaveCommandTrigger,
	linkCommandTrigger,
	dialCommandTrigger,
	endCommandTrigger,
	statsCommandTrigger,
	recordingCommandTrigger,
	logsCommandTrigger,
	auditCommandTrigger,
	diagCommandTrigger,
	listAllCommandTrigger,
	endAllCommandTrigger,
}

func (p *Plugin) getAutocompleteData() *model.AutocompleteData {
	data := model.NewAutocompleteData(rootCommandTrigger, "[command]",
		"Available commands: "+strings.Join(subCommands, ","))
	startCmdData := model.NewAutocompleteData(startCommandTrigger, "", "Starts a call in the current channel")
	startCmdData.AddTextArgument("[message]", "Root message for the call", "")
	data.AddCommand(startCmdData)
	data.AddCommand(model.NewAutocompleteData(joinCommandTrigger, "", "Joins a call in the current channel"))
	data.AddCommand(model.NewAutocompleteData(leaveCommandTrigger, "", "Leave a call in the current channel."))
	data.AddCommand(model.NewAutocompleteData(linkCommandTrigger, "", "Generate a link to join a call in the current channel."))
	dialCmdData := model.NewAutocompleteData(dialCommandTrigger, "[phone number]", "Dial an outbound phone number.")
	dialCmdData.AddTextArgument("[phone number]", "Phone number to dial", "")
	data.AddCommand(dialCmdData)
	data.AddCommand(model.NewAutocompleteData(statsCommandTrigger, "", "Show client-generated statistics about the call."))
	data.AddCommand(model.NewAutocompleteData(endCommandTrigger, "", "End the call for everyone. All the participants will drop immediately."))
	data.AddCommand(model.NewAutocompleteData(logsCommandTrigger, "", "Show client logs."))
	data.AddCommand(model.NewAutocompleteData(listAllCommandTrigger, "", "List all active calls (system admins only)."))
	data.AddCommand(model.NewAutocompleteData(endAllCommandTrigger, "", "End all active calls (system admins only)."))
	data.AddCommand(model.NewAutocompleteData(diagCommandTrigger, "", "Run Calls setup and connectivity diagnostics."))

	auditCmdData := model.NewAutocompleteData(auditCommandTrigger, "", "Generate a CSV attendance report of past calls, DM'd to you.")
	auditCmdData.AddNamedTextArgument("from", "Include calls that started on or after this date, UTC (YYYY-MM-DD)", "YYYY-MM-DD", "", false)
	auditCmdData.AddNamedTextArgument("to", "Include calls that started on or before this date, UTC (YYYY-MM-DD)", "YYYY-MM-DD", "", false)
	auditCmdData.AddNamedStaticListArgument("scope", "channel = current channel (default), all = every channel you can see", false, []model.AutocompleteListItem{
		{Item: "channel", HelpText: "Only the current channel"},
		{Item: "all", HelpText: "Every channel you're a member of (all channels for admins)"},
	})
	data.AddCommand(auditCmdData)

	recordingCmdData := model.NewAutocompleteData(recordingCommandTrigger, "", "Manage calls recordings")
	recordingCmdData.AddTextArgument("Available options: start, stop", "", "start|stop")
	data.AddCommand(recordingCmdData)

	if p.licenseChecker.HostControlsAllowed() {
		subCommands = append(subCommands, hostCommandTrigger)
		hostCmdData := model.NewAutocompleteData(hostCommandTrigger, "", "Change the host (system admins only).")
		hostCmdData.AddTextArgument("@username", "", "@*")
		data.AddCommand(hostCmdData)
	}

	return data
}

func (p *Plugin) registerCommands() error {
	if err := p.API.RegisterCommand(&model.Command{
		Trigger:          rootCommandTrigger,
		DisplayName:      "Call",
		Description:      "Start, join or leave a call",
		AutoComplete:     true,
		AutoCompleteDesc: "Available commands: " + strings.Join(subCommands, ", "),
		AutoCompleteHint: "[command]",
		AutocompleteData: p.getAutocompleteData(),
	}); err != nil {
		return fmt.Errorf("failed to register %s command: %w", rootCommandTrigger, err)
	}
	return nil
}

func (p *Plugin) unregisterCommands() error {
	if err := p.API.UnregisterCommand("", rootCommandTrigger); err != nil {
		return fmt.Errorf("failed to unregister %s command: %w", rootCommandTrigger, err)
	}
	return nil
}

func (p *Plugin) handleLinkCommand(args *model.CommandArgs) (*model.CommandResponse, error) {
	channel, appErr := p.API.GetChannel(args.ChannelId)
	if appErr != nil {
		return nil, appErr
	}

	team, appErr := p.API.GetTeam(args.TeamId)
	if appErr != nil {
		return nil, appErr
	}

	link := fmt.Sprintf("%s/%s/channels/%s?join_call=true", args.SiteURL, team.Name, channel.Id)

	return &model.CommandResponse{
		ResponseType: model.CommandResponseTypeEphemeral,
		Text:         fmt.Sprintf("Call link: %s", link),
	}, nil
}

func handleStatsCommand(fields []string) (*model.CommandResponse, error) {
	if len(fields) != 3 {
		return nil, fmt.Errorf("invalid number of arguments provided")
	}

	js, err := base64.StdEncoding.DecodeString(fields[2])
	if err != nil {
		return nil, fmt.Errorf("failed to decode payload: %w", err)
	}

	if len(js) < 2 {
		return nil, fmt.Errorf("invalid stats object")
	}

	if string(js) == "{}" {
		return nil, fmt.Errorf("empty stats object")
	}

	var buf bytes.Buffer
	if err := json.Indent(&buf, js, "", " "); err != nil {
		return nil, fmt.Errorf("failed to indent JSON: %w", err)
	}

	return &model.CommandResponse{
		ResponseType: model.CommandResponseTypeEphemeral,
		Text:         fmt.Sprintf("```json\n%s\n```", buf.String()),
	}, nil
}

func (p *Plugin) handleEndCallCommand() (*model.CommandResponse, error) {
	return &model.CommandResponse{}, nil
}

func (p *Plugin) handleRecordingCommand(fields []string) (*model.CommandResponse, error) {
	if len(fields) != 3 {
		return nil, fmt.Errorf("invalid number of arguments provided")
	}

	if subCmd := fields[2]; subCmd != "start" && subCmd != "stop" {
		return nil, fmt.Errorf("invalid subcommand %q", subCmd)
	}

	return &model.CommandResponse{}, nil
}

func (p *Plugin) handleHostCommand(args *model.CommandArgs, fields []string) (*model.CommandResponse, error) {
	if len(fields) != 3 {
		return nil, fmt.Errorf("invalid number of arguments provided")
	}

	newHostUsername := strings.TrimPrefix(fields[2], "@")

	newHost, appErr := p.API.GetUserByUsername(newHostUsername)
	if appErr != nil {
		return nil, fmt.Errorf("could not find user %q", newHostUsername)
	}

	if err := p.changeHost(args.UserId, args.ChannelId, newHost.Id); err != nil {
		return nil, err
	}

	return &model.CommandResponse{}, nil
}

func (p *Plugin) ExecuteCommand(_ *plugin.Context, args *model.CommandArgs) (*model.CommandResponse, *model.AppError) {
	fields := strings.Fields(args.Command)

	rootCmd := strings.TrimPrefix(fields[0], "/")
	if rootCmd != rootCommandTrigger {
		return &model.CommandResponse{
			ResponseType: model.CommandResponseTypeEphemeral,
			Text:         fmt.Sprintf("Unknown command: %s", rootCmd),
		}, nil
	}

	if len(fields) < 2 {
		return &model.CommandResponse{
			ResponseType: model.CommandResponseTypeEphemeral,
			Text:         "Invalid number of arguments provided",
		}, nil
	}

	subCmd := fields[1]

	buildCommandResponse := func(resp *model.CommandResponse, err error) (*model.CommandResponse, *model.AppError) {
		if err != nil {
			return &model.CommandResponse{
				ResponseType: model.CommandResponseTypeEphemeral,
				Text:         fmt.Sprintf("Error: %s", err.Error()),
			}, nil
		}
		return resp, nil
	}

	if subCmd == linkCommandTrigger {
		return buildCommandResponse(p.handleLinkCommand(args))
	}

	if subCmd == statsCommandTrigger {
		return buildCommandResponse(handleStatsCommand(fields))
	}

	if subCmd == endCommandTrigger {
		return buildCommandResponse(p.handleEndCallCommand())
	}

	if subCmd == listAllCommandTrigger {
		return buildCommandResponse(p.handleListAllCommand(args))
	}

	if subCmd == endAllCommandTrigger {
		return buildCommandResponse(p.handleEndAllCommand(args))
	}

	if subCmd == dialCommandTrigger {
		// The webapp intercepts /call dial client-side. Reaching the server
		// means the client didn't handle it (e.g. mobile), so just inform.
		return &model.CommandResponse{
			ResponseType: model.CommandResponseTypeEphemeral,
			Text:         "Outbound dialing is only supported in the web/desktop app.",
		}, nil
	}

	if subCmd == diagCommandTrigger {
		return buildCommandResponse(p.handleDiagCommand(args, fields))
	}

	if subCmd == recordingCommandTrigger {
		return buildCommandResponse(p.handleRecordingCommand(fields))
	}

	if subCmd == auditCommandTrigger {
		return buildCommandResponse(p.handleAuditCommand(args, fields))
	}

	if subCmd == hostCommandTrigger && p.licenseChecker.HostControlsAllowed() {
		return buildCommandResponse(p.handleHostCommand(args, fields))
	}

	for _, cmd := range subCommands {
		if cmd == subCmd {
			return &model.CommandResponse{}, nil
		}
	}

	return &model.CommandResponse{
		ResponseType: model.CommandResponseTypeEphemeral,
		Text:         "Invalid subcommand: " + subCmd,
	}, nil
}
