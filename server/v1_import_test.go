// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"testing"

	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestIsCallsV1Enabled(t *testing.T) {
	configWithV1 := func(enabled bool) *model.Config {
		return &model.Config{PluginSettings: model.PluginSettings{
			PluginStates: map[string]*model.PluginState{callsV1PluginID: {Enable: enabled}},
		}}
	}

	t.Run("not in plugin states", func(t *testing.T) {
		p, mockAPI := newDiagTestPlugin(t)
		mockAPI.ExpectedCalls = nil
		mockAPI.On("GetConfig").Return(&model.Config{})
		assert.False(t, p.isCallsV1Enabled())
	})

	t.Run("disabled", func(t *testing.T) {
		p, mockAPI := newDiagTestPlugin(t)
		mockAPI.ExpectedCalls = nil
		mockAPI.On("GetConfig").Return(configWithV1(false))
		assert.False(t, p.isCallsV1Enabled())
	})

	t.Run("enabled by default but not installed", func(t *testing.T) {
		p, mockAPI := newDiagTestPlugin(t)
		mockAPI.ExpectedCalls = nil
		mockAPI.On("GetConfig").Return(configWithV1(true))
		mockAPI.On("GetPluginStatus", callsV1PluginID).Return(nil, model.NewAppError("GetPluginStatus", "app.plugin.not_installed.app_error", nil, "", 404))
		assert.False(t, p.isCallsV1Enabled())
	})

	t.Run("enabled and installed", func(t *testing.T) {
		p, mockAPI := newDiagTestPlugin(t)
		mockAPI.ExpectedCalls = nil
		mockAPI.On("GetConfig").Return(configWithV1(true))
		mockAPI.On("GetPluginStatus", callsV1PluginID).Return(&model.PluginStatus{PluginId: callsV1PluginID}, nil)
		assert.True(t, p.isCallsV1Enabled())
	})
}

func TestImportFromV1(t *testing.T) {
	p := newDiagProbePlugin(t, "wss://lk.example.com")
	mockAPI := p.API.(*pluginMocks.MockAPI)
	for _, c := range mockAPI.ExpectedCalls {
		if c.Method == "GetConfig" {
			c.Unset()
		}
	}

	v1JobCfg := []byte(`{"URL":"http://offloader:4545","ClientID":"diagid","AuthKey":"secret"}`)
	_, err := p.store.WriterDB().Exec(`INSERT INTO PluginKeyValueStore (PluginId, PKey, PValue, ExpireAt) VALUES ($1, $2, $3, 0)`,
		callsV1PluginID, jobServiceConfigKey, v1JobCfg)
	require.NoError(t, err)

	cfg := &model.Config{PluginSettings: model.PluginSettings{Plugins: map[string]map[string]any{
		callsV1PluginID: {
			"maxcallparticipants":  42,
			"enableringing":        true,
			"rtcdserviceurl":       "http://rtcd:8045",
			"turnstaticauthsecret": "v1-secret",
		},
		manifest.Id: {
			"enableringing": false,
		},
	}}}

	var saved map[string]any
	mockAPI.On("GetConfig").Return(cfg)
	mockAPI.On("SavePluginConfig", mock.Anything).Run(func(args mock.Arguments) {
		saved = args.Get(0).(map[string]any)
	}).Return(nil).Once()

	require.NoError(t, p.importFromV1())

	assert.Equal(t, map[string]any{
		"maxcallparticipants": 42,
		"enableringing":       false,
	}, saved)

	jobCfg, err := p.KVGet(jobServiceConfigKey, true)
	require.NoError(t, err)
	assert.JSONEq(t, string(v1JobCfg), string(jobCfg))

	t.Run("runs only once", func(t *testing.T) {
		_, err := p.store.WriterDB().Exec(`DELETE FROM PluginKeyValueStore WHERE PluginId = $1 AND PKey = $2`, manifest.Id, jobServiceConfigKey)
		require.NoError(t, err)

		require.NoError(t, p.importFromV1())

		jobCfg, err := p.KVGet(jobServiceConfigKey, true)
		require.NoError(t, err)
		assert.Empty(t, jobCfg)
	})
}
