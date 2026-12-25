// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mattermost/mattermost-plugin-calls/server/cluster"
	"github.com/mattermost/mattermost-plugin-calls/server/enterprise"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/gorilla/mux"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestHandleGetVersion(t *testing.T) {
	for _, fips := range []bool{false, true} {
		setFIPSEnabled(t, fips)
		p := &Plugin{}

		w := httptest.NewRecorder()
		p.handleGetVersion(w, httptest.NewRequest(http.MethodGet, "/version", nil))

		require.Equal(t, http.StatusOK, w.Code)
		require.Equal(t, "application/json", w.Header().Get("Content-Type"))

		var info map[string]any
		require.NoError(t, json.NewDecoder(w.Body).Decode(&info))
		require.Equal(t, map[string]any{
			"version": manifest.Version,
			"build":   buildHash,
			"fips":    fips,
		}, info)
	}
}

func TestHandleGetAllCallChannelStatesFresh(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)

	cfg := &configuration{}
	cfg.SetDefaults()

	p := &Plugin{
		MattermostPlugin:  plugin.MattermostPlugin{API: mockAPI},
		metrics:           mockMetrics,
		callsClusterLocks: map[string]*cluster.Mutex{},
		store:             store,
		nodeID:            "test-node",
		botID:             model.NewId(),
		configuration:     cfg,
		dirtyCalls:        map[string]struct{}{},
		dirtyCallsCh:      make(chan struct{}, 1),
	}
	p.licenseChecker = enterprise.NewLicenseChecker(p.API)

	mockMetrics.On("ObserveAppHandlersTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("ObserveClusterMutexGrabTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("ObserveClusterMutexLockedTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("IncWebSocketEvent", mock.Anything, mock.Anything).Maybe()
	mockAPI.On("PublishWebSocketEvent", mock.AnythingOfType("string"), mock.Anything,
		mock.AnythingOfType("*model.WebsocketBroadcast")).Maybe()
	mockAPI.On("GetConfig").Return(&model.Config{}, nil).Maybe()
	mockAPI.On("GetLicense").Return(&model.License{SkuShortName: "enterprise"}, nil).Maybe()
	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil).Maybe()
	mockAPI.On("KVDelete", mock.Anything).Return(nil).Maybe()
	mockAPI.On("HasPermissionTo", mock.AnythingOfType("string"), mock.Anything).Return(true).Maybe()
	mockAPI.On("HasPermissionToChannel", mock.Anything, mock.Anything, mock.Anything).Return(true).Maybe()
	mockAPI.On("GetChannel", mock.AnythingOfType("string")).Return(&model.Channel{
		Id: model.NewId(), Name: "town-square", DisplayName: "Town Square", Type: model.ChannelTypeOpen,
	}, nil).Maybe()
	for _, method := range []string{"LogDebug", "LogInfo", "LogWarn", "LogError"} {
		for n := 1; n <= 24; n++ {
			args := make([]any, n)
			for i := range args {
				args[i] = mock.Anything
			}
			mockAPI.On(method, args...).Maybe()
		}
	}

	channelID := model.NewId()
	userID := model.NewId()

	state, err := p.lockCallReturnState(channelID)
	require.NoError(t, err)
	_, err = p.addUserSession(state, nil, userID, model.NewId(), channelID, "", "", model.ChannelTypeOpen)
	p.unlockCall(channelID)
	require.NoError(t, err)

	mockAPI.On("GetChannelMembersForUser", "", userID, 0, 200).Return([]*model.ChannelMember{{
		ChannelId: channelID, UserId: userID, Roles: model.ChannelUserRoleId,
	}}, nil)
	mockAPI.On("RolesGrantPermission", mock.Anything, model.PermissionReadChannel.Id).Return(true)

	for _, target := range []string{"/channels", "/channels?fresh=true"} {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.Header.Set("Mattermost-User-Id", userID)
		w := httptest.NewRecorder()
		p.handleGetAllCallChannelStates(w, req)

		require.Equal(t, http.StatusOK, w.Code, target)

		var channels []map[string]any
		require.NoError(t, json.NewDecoder(w.Body).Decode(&channels), target)
		require.Len(t, channels, 1, target)
		require.Equal(t, channelID, channels[0]["channel_id"], target)
		require.NotNil(t, channels[0]["call"], target)
	}
}

func TestHandlePostCallsChannel(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)

	cfg := &configuration{}
	cfg.SetDefaults()

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{API: mockAPI},
		metrics:          mockMetrics,
		store:            store,
		configuration:    cfg,
	}

	userID := model.NewId()
	channelID := model.NewId()

	mockMetrics.On("IncWebSocketEvent", mock.Anything, mock.Anything).Maybe()
	mockAPI.On("HasPermissionTo", userID, model.PermissionManageSystem).Return(true)
	mockAPI.On("PublishWebSocketEvent", mock.AnythingOfType("string"), mock.Anything,
		mock.AnythingOfType("*model.WebsocketBroadcast")).Maybe()
	mockAPI.On("LogDebug", mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything).Maybe()

	// The first request creates the stored channel, the later ones update it.
	for _, enabled := range []bool{false, true, false} {
		body := `{"enabled": false}`
		if enabled {
			body = `{"enabled": true}`
		}
		req := httptest.NewRequest(http.MethodPost, "/"+channelID, strings.NewReader(body))
		req.Header.Set("Mattermost-User-Id", userID)
		req = mux.SetURLVars(req, map[string]string{"channel_id": channelID})
		w := httptest.NewRecorder()

		p.handlePostCallsChannel(w, req)

		require.Equal(t, http.StatusOK, w.Code, body)
		require.Equal(t, "application/json", w.Header().Get("Content-Type"), body)

		var channel public.CallsChannel
		require.NoError(t, json.NewDecoder(w.Body).Decode(&channel), body)
		require.Equal(t, channelID, channel.ChannelID, body)
		require.Equal(t, enabled, channel.Enabled, body)
	}
}
