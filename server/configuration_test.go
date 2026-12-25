// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/livekit/protocol/auth"
	transcriber "github.com/mattermost/calls-transcriber/cmd/transcriber/config"
	"github.com/mattermost/mattermost-plugin-calls/server/enterprise"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

const testLiveKitAPISecret = "this-is-a-32-plus-character-test-secret"

func TestConfigurationIsValid(t *testing.T) {
	setFIPSEnabled(t, false)

	var defaultConfig configuration
	defaultConfig.SetDefaults()

	tcs := []struct {
		name  string
		input configuration
		err   string
	}{
		{
			name: "invalid MaxCallParticipants",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.MaxCallParticipants = model.NewPointer(-1)
				return cfg
			}(),
			err: "MaxCallParticipants is not valid",
		},
		{
			name: "MaxRecordingDuration not in range",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.MaxRecordingDuration = model.NewPointer(1)
				return cfg
			}(),
			err: "MaxRecordingDuration is not valid: range should be [15, 180]",
		},
		{
			name: "invalid RecordingQuality",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.RecordingQuality = "invalid"
				return cfg
			}(),
			err: "RecordingQuality is not valid",
		},
		{
			name: "invalid LiveCaptionsModelSize",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.EnableRecordings = model.NewPointer(true)
				cfg.EnableTranscriptions = model.NewPointer(true)
				cfg.EnableLiveCaptions = model.NewPointer(true)
				cfg.LiveCaptionsModelSize = ""
				return cfg
			}(),
			err: "LiveCaptionsModelSize is not valid",
		},
		{
			name: "invalid LiveCaptionsNumTranscribers",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.EnableRecordings = model.NewPointer(true)
				cfg.EnableTranscriptions = model.NewPointer(true)
				cfg.EnableLiveCaptions = model.NewPointer(true)
				cfg.LiveCaptionsNumTranscribers = model.NewPointer(0)
				return cfg
			}(),
			err: "LiveCaptionsNumTranscribers is not valid: should be greater than 0",
		},
		{
			name: "invalid LiveCaptionsNumThreadsPerTranscriber",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.EnableRecordings = model.NewPointer(true)
				cfg.EnableTranscriptions = model.NewPointer(true)
				cfg.EnableLiveCaptions = model.NewPointer(true)
				cfg.LiveCaptionsNumThreadsPerTranscriber = model.NewPointer(0)
				return cfg
			}(),
			err: "LiveCaptionsNumThreadsPerTranscriber is not valid: should be greater than 0",
		},
		{
			name: "blank LiveCaptionsLanguage is valid",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.EnableRecordings = model.NewPointer(true)
				cfg.EnableTranscriptions = model.NewPointer(true)
				cfg.EnableLiveCaptions = model.NewPointer(true)
				cfg.LiveCaptionsLanguage = ""
				return cfg
			}(),
		},
		{
			name: "invalid LiveCaptionsLanguage",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.EnableRecordings = model.NewPointer(true)
				cfg.EnableTranscriptions = model.NewPointer(true)
				cfg.EnableLiveCaptions = model.NewPointer(true)
				cfg.LiveCaptionsLanguage = "inv"
				return cfg
			}(),
			err: "LiveCaptionsLanguage is not valid: should be a 2-letter ISO 639 set 1 language code, or blank for default",
		},
		{
			name: "invalid TranscriberNumThreads",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.EnableRecordings = model.NewPointer(true)
				cfg.EnableTranscriptions = model.NewPointer(true)
				cfg.TranscriberNumThreads = model.NewPointer(0)
				return cfg
			}(),
			err: "TranscriberNumThreads is not valid: should be greater than 0",
		},
		{
			name: "short LiveKitAPISecret",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.LiveKitAPISecret = strings.Repeat("s", minLiveKitAPISecretLength-1)
				return cfg
			}(),
			err: "LiveKitAPISecret is not valid: must be at least 32 characters",
		},
		{
			name: "minimum length LiveKitAPISecret",
			input: func() configuration {
				var cfg configuration
				cfg.SetDefaults()
				cfg.LiveKitAPISecret = strings.Repeat("s", minLiveKitAPISecretLength)
				return cfg
			}(),
		},
		{
			name:  "defaults",
			input: defaultConfig,
		},
	}

	for _, tc := range tcs {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.input.IsValid()
			if tc.err == "" {
				require.NoError(t, err)
			} else {
				require.EqualError(t, err, tc.err)
			}
		})
	}
}

func TestGetClientConfig(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}

	defer mockAPI.AssertExpectations(t)

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		licenseChecker: enterprise.NewLicenseChecker(mockAPI),
	}

	mockAPI.On("GetLicense").Return(&model.License{
		SkuShortName: "starter",
	})
	mockAPI.On("GetConfig").Return(&model.Config{})

	clientCfg := p.getClientConfig(p.getConfiguration())

	// defaults
	require.Equal(t, model.NewPointer(true), clientCfg.AllowEnableCalls)
	require.Equal(t, p.getConfiguration().AllowEnableCalls, clientCfg.AllowEnableCalls)
	require.Equal(t, model.NewPointer(false), clientCfg.DefaultEnabled)
	require.Equal(t, p.getConfiguration().DefaultEnabled, clientCfg.DefaultEnabled)
	require.Equal(t, model.NewPointer(true), clientCfg.EnableDMVideo)
	require.Equal(t, model.NewPointer(false), clientCfg.EnableMultiPartyVideo)

	*p.configuration.AllowEnableCalls = false
	*p.configuration.DefaultEnabled = true
	*p.configuration.EnableDMVideo = false
	*p.configuration.EnableMultiPartyVideo = true
	clientCfg = p.getClientConfig(p.getConfiguration())
	require.Equal(t, true, *clientCfg.AllowEnableCalls)
	require.Equal(t, p.getConfiguration().DefaultEnabled, clientCfg.DefaultEnabled)
	require.Equal(t, model.NewPointer(false), clientCfg.EnableDMVideo)
	require.Equal(t, model.NewPointer(true), clientCfg.EnableMultiPartyVideo)

	// Clone copies the value rather than sharing the pointer.
	cloned := p.getConfiguration().Clone()
	require.Equal(t, model.NewPointer(false), cloned.EnableDMVideo)
	*cloned.EnableDMVideo = true
	require.False(t, *p.configuration.EnableDMVideo)
	require.Equal(t, model.NewPointer(true), cloned.EnableMultiPartyVideo)
	*cloned.EnableMultiPartyVideo = false
	require.True(t, *p.configuration.EnableMultiPartyVideo)

	// Host controls
	require.Equal(t, false, clientCfg.HostControlsAllowed)
	mockAPI.On("GetLicense").Unset()
	mockAPI.On("GetLicense").Return(&model.License{
		SkuShortName: "professional",
	})
	clientCfg = p.getClientConfig(p.getConfiguration())
	require.Equal(t, true, clientCfg.HostControlsAllowed)

	// Multi-party video needs Enterprise Advanced.
	require.False(t, clientCfg.MultiPartyVideoAllowed)
	mockAPI.On("GetLicense").Unset()
	mockAPI.On("GetLicense").Return(&model.License{
		SkuShortName: "advanced",
	})
	clientCfg = p.getClientConfig(p.getConfiguration())
	require.True(t, clientCfg.MultiPartyVideoAllowed)

	// admin config
	adminClientCfg := p.getAdminClientConfig(p.getConfiguration())
	require.Equal(t, transcriber.TranscribeAPI(transcriber.TranscribeAPIWhisperCPP), adminClientCfg.TranscribeAPI)
	require.Empty(t, adminClientCfg.TranscribeAPIAzureSpeechKey)
	require.Empty(t, adminClientCfg.LiveKitAPISecret)
	require.Empty(t, adminClientCfg.SIPTrunkAuthPassword)

	p.configuration.TranscribeAPIAzureSpeechKey = "azure-key"
	p.configuration.LiveKitAPIKey = "lk-key"
	p.configuration.LiveKitAPISecret = testLiveKitAPISecret
	p.configuration.SIPTrunkAuthPassword = "sip-pass"
	adminClientCfg = p.getAdminClientConfig(p.getConfiguration())
	require.Equal(t, model.FakeSetting, adminClientCfg.TranscribeAPIAzureSpeechKey)
	require.Equal(t, model.FakeSetting, adminClientCfg.LiveKitAPISecret)
	require.Equal(t, model.FakeSetting, adminClientCfg.SIPTrunkAuthPassword)
	require.Equal(t, "lk-key", adminClientCfg.LiveKitAPIKey)

	require.Equal(t, "azure-key", p.configuration.TranscribeAPIAzureSpeechKey)
	require.Equal(t, testLiveKitAPISecret, p.configuration.LiveKitAPISecret)
	require.Equal(t, "sip-pass", p.configuration.SIPTrunkAuthPassword)
}

func TestGetAdminClientConfigMasksManifestSecrets(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	defer mockAPI.AssertExpectations(t)
	mockAPI.On("GetLicense").Return(&model.License{})
	mockAPI.On("GetConfig").Return(&model.Config{}).Maybe()

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		licenseChecker: enterprise.NewLicenseChecker(mockAPI),
	}

	settings := manifest.SettingsSchema.Settings
	for _, section := range manifest.SettingsSchema.Sections {
		settings = append(settings, section.Settings...)
	}

	cfg := p.getConfiguration()
	var secretKeys []string
	for _, s := range settings {
		if !s.Secret {
			continue
		}
		field := reflect.ValueOf(cfg).Elem().FieldByName(s.Key)
		require.True(t, field.IsValid(), "secret setting %s has no configuration field", s.Key)
		require.Equal(t, reflect.String, field.Kind(), "secret setting %s is not a string", s.Key)
		field.SetString("secret-value")
		secretKeys = append(secretKeys, s.Key)
	}
	require.ElementsMatch(t, secretSettingKeys, secretKeys)
	p.configuration = cfg

	adminCfg := p.getAdminClientConfig(p.getConfiguration())
	for _, key := range secretKeys {
		require.Equal(t, model.FakeSetting, reflect.ValueOf(adminCfg).FieldByName(key).String(), "secret setting %s is not masked", key)
	}
}

func TestConfigurationWillBeSaved(t *testing.T) {
	setup := func(t *testing.T) (*Plugin, *pluginMocks.MockAPI) {
		t.Helper()
		mockAPI := &pluginMocks.MockAPI{}
		p := &Plugin{
			MattermostPlugin: plugin.MattermostPlugin{
				API: mockAPI,
			},
		}
		return p, mockAPI
	}

	pluginCfg := func(data map[string]interface{}) *model.Config {
		return &model.Config{
			PluginSettings: model.PluginSettings{
				Plugins: map[string]map[string]interface{}{
					manifest.Id: data,
				},
			},
		}
	}

	t.Run("nil config", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("LogDebug", "ConfigurationWillBeSaved", "origin", mock.AnythingOfType("string")).Return()
		mockAPI.On("LogWarn", "newCfg should not be nil", "origin", mock.AnythingOfType("string")).Return()

		retCfg, err := p.ConfigurationWillBeSaved(nil)
		require.Nil(t, retCfg)
		require.NoError(t, err)
	})

	t.Run("valid empty config", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("LogDebug", "ConfigurationWillBeSaved", "origin", mock.AnythingOfType("string")).Return()

		retCfg, err := p.ConfigurationWillBeSaved(pluginCfg(map[string]interface{}{}))
		require.Nil(t, retCfg)
		require.NoError(t, err)
	})

	t.Run("valid config with non-secret parameter", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("LogDebug", "ConfigurationWillBeSaved", "origin", mock.AnythingOfType("string")).Return()

		retCfg, err := p.ConfigurationWillBeSaved(pluginCfg(map[string]interface{}{
			"maxcallparticipants": float64(50),
		}))
		require.Nil(t, retCfg)
		require.NoError(t, err)
	})

	t.Run("sanitized secret field", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("LogDebug", "ConfigurationWillBeSaved", "origin", mock.AnythingOfType("string")).Return()

		retCfg, err := p.ConfigurationWillBeSaved(pluginCfg(map[string]interface{}{
			"livekitapisecret": model.FakeSetting,
		}))
		require.Nil(t, retCfg)
		require.NoError(t, err)
	})

	t.Run("sanitized azure speech key", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("LogDebug", "ConfigurationWillBeSaved", "origin", mock.AnythingOfType("string")).Return()

		retCfg, err := p.ConfigurationWillBeSaved(pluginCfg(map[string]interface{}{
			"transcribeapiazurespeechkey": model.FakeSetting,
		}))
		require.Nil(t, retCfg)
		require.NoError(t, err)
	})

	t.Run("invalid MaxCallParticipants", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("LogDebug", "ConfigurationWillBeSaved", "origin", mock.AnythingOfType("string")).Return()

		retCfg, err := p.ConfigurationWillBeSaved(pluginCfg(map[string]interface{}{
			"maxcallparticipants": float64(-1),
		}))
		require.Nil(t, retCfg)
		require.Error(t, err)
		var appErr *model.AppError
		require.True(t, errors.As(err, &appErr))
		require.Contains(t, appErr.Message, "MaxCallParticipants is not valid")
	})

	t.Run("short LiveKit secret", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("LogDebug", "ConfigurationWillBeSaved", "origin", mock.AnythingOfType("string")).Return()

		retCfg, err := p.ConfigurationWillBeSaved(pluginCfg(map[string]interface{}{
			"livekitapisecret": "secret",
		}))
		require.Nil(t, retCfg)
		var appErr *model.AppError
		require.True(t, errors.As(err, &appErr))
		require.Contains(t, appErr.Message, "LiveKitAPISecret is not valid")
	})
}

func TestLoadConfigLiveKitAPISecretFromEnv(t *testing.T) {
	setup := func(t *testing.T) *Plugin {
		t.Helper()
		mockAPI := &pluginMocks.MockAPI{}
		t.Cleanup(func() { mockAPI.AssertExpectations(t) })
		mockAPI.On("LoadPluginConfiguration", mock.AnythingOfType("*main.configuration")).Return(nil)
		mockAPI.On("GetLicense").Return(nil)
		return &Plugin{MattermostPlugin: plugin.MattermostPlugin{API: mockAPI}}
	}

	t.Run("short secret is rejected", func(t *testing.T) {
		t.Setenv("MM_CALLS_LIVE_KIT_API_SECRET", "secret")
		p := setup(t)
		require.ErrorContains(t, p.loadConfig(), "LiveKitAPISecret is not valid")
		require.Nil(t, p.configuration)
	})

	t.Run("long secret is accepted", func(t *testing.T) {
		t.Setenv("MM_CALLS_LIVE_KIT_API_SECRET", testLiveKitAPISecret)
		p := setup(t)
		require.NoError(t, p.loadConfig())
		require.Equal(t, testLiveKitAPISecret, p.getConfiguration().LiveKitAPISecret)
	})
}

func TestLiveKitTokenSigningWithMinLengthSecret(t *testing.T) {
	secret := strings.Repeat("s", minLiveKitAPISecretLength)

	token, err := auth.NewAccessToken("testkey", secret).
		SetIdentity("user").
		SetVideoGrant(&auth.VideoGrant{RoomJoin: true, Room: "room"}).
		ToJWT()
	require.NoError(t, err)

	verifier, err := auth.ParseAPIToken(token)
	require.NoError(t, err)
	_, claims, err := verifier.Verify(secret)
	require.NoError(t, err)
	require.Equal(t, "user", claims.Identity)
}

func TestOutboundAllowedTeams(t *testing.T) {
	tests := []struct {
		name     string
		input    string
		expected []string
	}{
		{"empty returns nil", "", nil},
		{"single name", "sales", []string{"sales"}},
		{"semicolon separated", "sales;engineering", []string{"sales", "engineering"}},
		{"comma separated", "sales,engineering", []string{"sales", "engineering"}},
		{"mixed separators", "sales;engineering,support", []string{"sales", "engineering", "support"}},
		{"whitespace trimmed", "  sales ; engineering ", []string{"sales", "engineering"}},
		{"uppercased normalized", "Sales;ENGINEERING", []string{"sales", "engineering"}},
		{"empty segments skipped", "sales;;engineering", []string{"sales", "engineering"}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cfg := &configuration{LiveKitSIPOutboundAllowedTeams: tc.input}
			require.Equal(t, tc.expected, cfg.outboundAllowedTeams())
		})
	}
}

func TestGetLiveKitPrivateURL(t *testing.T) {
	t.Run("falls back to public URL", func(t *testing.T) {
		cfg := &configuration{LiveKitURL: "wss://lk.example.com"}
		require.Equal(t, "wss://lk.example.com", cfg.getLiveKitPrivateURL())
	})

	t.Run("falls back to public URL env override", func(t *testing.T) {
		t.Setenv("MM_CALLS_LIVEKIT_URL", "wss://env.example.com")
		cfg := &configuration{LiveKitURL: "wss://lk.example.com"}
		require.Equal(t, "wss://env.example.com", cfg.getLiveKitPrivateURL())
	})

	t.Run("private URL setting takes precedence", func(t *testing.T) {
		t.Setenv("MM_CALLS_LIVEKIT_URL", "wss://env.example.com")
		cfg := &configuration{
			LiveKitURL:        "wss://lk.example.com",
			LiveKitPrivateURL: "ws://livekit-server.livekit.svc.cluster.local",
		}
		require.Equal(t, "ws://livekit-server.livekit.svc.cluster.local", cfg.getLiveKitPrivateURL())
		require.Equal(t, "wss://env.example.com", cfg.getLiveKitURL())
	})

	t.Run("private URL env override takes precedence", func(t *testing.T) {
		t.Setenv("MM_CALLS_LIVEKIT_PRIVATE_URL", "ws://env-private:7880")
		cfg := &configuration{
			LiveKitURL:        "wss://lk.example.com",
			LiveKitPrivateURL: "ws://livekit-server.livekit.svc.cluster.local",
		}
		require.Equal(t, "ws://env-private:7880", cfg.getLiveKitPrivateURL())
	})
}

func TestIsUserInAllowedTeams(t *testing.T) {
	setup := func(t *testing.T) (*Plugin, *pluginMocks.MockAPI) {
		t.Helper()
		mockAPI := &pluginMocks.MockAPI{}
		p := &Plugin{MattermostPlugin: plugin.MattermostPlugin{API: mockAPI}}
		return p, mockAPI
	}

	t.Run("empty allowed list permits anyone", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		require.True(t, p.isUserInAllowedTeams("user1", nil))
	})

	t.Run("member of allowed team returns true", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("GetTeamsForUser", "user1").Return([]*model.Team{{Name: "sales"}, {Name: "engineering"}}, nil)
		require.True(t, p.isUserInAllowedTeams("user1", []string{"sales"}))
	})

	t.Run("not a member of any allowed team returns false", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("GetTeamsForUser", "user1").Return([]*model.Team{{Name: "finance"}}, nil)
		require.False(t, p.isUserInAllowedTeams("user1", []string{"sales", "engineering"}))
	})

	t.Run("API error returns false", func(t *testing.T) {
		p, mockAPI := setup(t)
		defer mockAPI.AssertExpectations(t)
		mockAPI.On("GetTeamsForUser", "user1").Return(nil, &model.AppError{Message: "db error"})
		mockAPI.On("LogError", "isUserInAllowedTeams: failed to get teams",
			"origin", mock.AnythingOfType("string"),
			"userID", "user1", "err", "db error").Return()
		require.False(t, p.isUserInAllowedTeams("user1", []string{"sales"}))
	})
}
