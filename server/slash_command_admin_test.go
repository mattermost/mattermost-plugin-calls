// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/cluster"
	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/enterprise"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestAdminCallCommands(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)

	cfg := &configuration{}
	cfg.SetDefaults()
	cfg.DefaultEnabled = model.NewPointer(true)

	p := &Plugin{
		MattermostPlugin:  plugin.MattermostPlugin{API: mockAPI},
		metrics:           mockMetrics,
		callsClusterLocks: map[string]*cluster.Mutex{},
		store:             store,
		nodeID:            "test-node",
		botID:             model.NewId(),
		configuration:     cfg, // no LiveKit URL: livekitDeleteRoom is a no-op
		dirtyCalls:        map[string]struct{}{},
		dirtyCallsCh:      make(chan struct{}, 1),
		dmNoAnswerTimers:  map[string]*time.Timer{},
		sipNoAnswerTimers: map[string]*sipNoAnswerTimer{},
	}
	p.licenseChecker = enterprise.NewLicenseChecker(p.API)

	mockMetrics.On("ObserveAppHandlersTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("ObserveClusterMutexGrabTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("ObserveClusterMutexLockedTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("IncWebSocketEvent", mock.Anything, mock.Anything).Maybe()
	mockAPI.On("GetConfig").Return(&model.Config{}, nil).Maybe()
	mockAPI.On("GetLicense").Return(&model.License{SkuShortName: "enterprise"}, nil).Maybe()
	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil).Maybe()
	mockAPI.On("KVDelete", mock.Anything).Return(nil).Maybe()
	mockAPI.On("PublishWebSocketEvent", mock.AnythingOfType("string"), mock.Anything,
		mock.AnythingOfType("*model.WebsocketBroadcast")).Maybe()
	mockAPI.On("GetChannel", mock.Anything).Return(nil, &model.AppError{Message: "nope"}).Maybe()
	mockAPI.On("GetPost", mock.Anything).Return(nil, &model.AppError{Message: "nope"}).Maybe()
	for _, method := range []string{"LogDebug", "LogInfo", "LogWarn", "LogError"} {
		for n := 1; n <= 20; n++ {
			args := make([]any, n)
			for i := range args {
				args[i] = mock.Anything
			}
			mockAPI.On(method, args...).Maybe()
		}
	}

	adminID := model.NewId()
	userID := model.NewId()
	mockAPI.On("HasPermissionTo", adminID, model.PermissionManageSystem).Return(true).Maybe()
	mockAPI.On("HasPermissionTo", userID, model.PermissionManageSystem).Return(false).Maybe()

	// newCall starts a call through the normal join path with one live session.
	newCall := func(t *testing.T) *public.Call {
		t.Helper()
		channelID := model.NewId()
		state, err := p.lockCallReturnState(channelID)
		require.NoError(t, err)
		defer p.unlockCall(channelID)
		state, err = p.addUserSession(state, nil, userID, model.NewId(), channelID, "", "", model.ChannelTypeDirect)
		require.NoError(t, err)
		return &state.Call
	}

	t.Run("non-admins are rejected", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		call := newCall(t)

		_, err := p.handleListAllCommand(&model.CommandArgs{UserId: userID})
		require.ErrorIs(t, err, errAdminOnlyCommand)
		_, err = p.handleEndAllCommand(&model.CommandArgs{UserId: userID})
		require.ErrorIs(t, err, errAdminOnlyCommand)

		active, err := p.store.GetAllActiveCalls(db.GetCallOpts{FromWriter: true})
		require.NoError(t, err)
		require.Len(t, active, 1)
		assert.Equal(t, call.ID, active[0].ID)
	})

	t.Run("list-all with no calls", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		resp, err := p.handleListAllCommand(&model.CommandArgs{UserId: adminID})
		require.NoError(t, err)
		assert.Equal(t, "No active calls.", resp.Text)
	})

	t.Run("list-all spans channels", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		c1, c2 := newCall(t), newCall(t)

		resp, err := p.handleListAllCommand(&model.CommandArgs{UserId: adminID})
		require.NoError(t, err)
		assert.Contains(t, resp.Text, "2 active call(s)")
		assert.Contains(t, resp.Text, c1.ChannelID)
		assert.Contains(t, resp.Text, c2.ChannelID)
	})

	t.Run("list-all counts only current participants", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		call := newCall(t)
		// Add a user who is a past participant but has no live session.
		call.Props.Participants[model.NewId()] = struct{}{}
		require.NoError(t, p.store.UpdateCall(call))

		resp, err := p.handleListAllCommand(&model.CommandArgs{UserId: adminID})
		require.NoError(t, err)
		assert.Contains(t, resp.Text, "| 1 |")
	})

	t.Run("end-all with no calls", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		resp, err := p.handleEndAllCommand(&model.CommandArgs{UserId: adminID})
		require.NoError(t, err)
		assert.Equal(t, "Ended 0 call(s).", resp.Text)
	})

	t.Run("end-all ends every call and removes sessions", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		c1, c2 := newCall(t), newCall(t)

		resp, err := p.handleEndAllCommand(&model.CommandArgs{UserId: adminID})
		require.NoError(t, err)
		assert.Contains(t, resp.Text, "Ended 2 call(s).")
		assert.Contains(t, resp.Text, c1.ChannelID)
		assert.Contains(t, resp.Text, c2.ChannelID)

		active, err := p.store.GetAllActiveCalls(db.GetCallOpts{FromWriter: true})
		require.NoError(t, err)
		assert.Empty(t, active)

		for _, c := range []*public.Call{c1, c2} {
			sessions, err := p.store.GetCallSessions(c.ID, db.GetCallSessionOpts{FromWriter: true})
			require.NoError(t, err)
			assert.Empty(t, sessions)
		}
	})

	t.Run("end-all reports calls whose LiveKit room could not be deleted", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		lk := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "boom", http.StatusInternalServerError)
		}))
		defer lk.Close()
		prev := p.configuration
		cfg := *prev
		cfg.LiveKitURL, cfg.LiveKitAPIKey, cfg.LiveKitAPISecret = lk.URL, "key", "secretsecretsecretsecretsecretsecret"
		p.configuration = &cfg
		defer func() { p.configuration = prev }()
		call := newCall(t)

		resp, err := p.handleEndAllCommand(&model.CommandArgs{UserId: adminID})
		require.NoError(t, err)
		assert.Contains(t, resp.Text, "Ended 1 call(s).")
		assert.Contains(t, resp.Text, "LiveKit room could not be deleted")
		assert.Contains(t, resp.Text, call.ChannelID)

		active, err := p.store.GetAllActiveCalls(db.GetCallOpts{FromWriter: true})
		require.NoError(t, err)
		assert.Empty(t, active, "state is cleaned up even when the room delete fails")
	})

	t.Run("commands dispatch through ExecuteCommand", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		newCall(t)

		resp, appErr := p.ExecuteCommand(nil, &model.CommandArgs{Command: "/call list-all", UserId: userID})
		require.Nil(t, appErr)
		assert.Contains(t, resp.Text, errAdminOnlyCommand.Error())

		resp, appErr = p.ExecuteCommand(nil, &model.CommandArgs{Command: "/call end-all", UserId: adminID})
		require.Nil(t, appErr)
		assert.Contains(t, resp.Text, "Ended 1 call(s).")
	})
}

func TestEscapeTableCell(t *testing.T) {
	assert.Equal(t, "Sales Support", escapeTableCell("Sales Support"))
	assert.Equal(t, `Sales \| Support`, escapeTableCell("Sales | Support"))
	assert.Equal(t, "a b", escapeTableCell("a\nb"))
}
