// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"crypto/fips140"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/mattermost/mattermost-plugin-calls/server/enterprise"

	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/gorilla/mux"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

var fipsProviderPath = regexp.MustCompile(`ossl-modules[^/]*/fips\.so$`)

func TestFIPSEnforced(t *testing.T) {
	if os.Getenv("EXPECT_FIPS") != "true" {
		t.Skip("set EXPECT_FIPS=true to check FIPS enforcement")
	}

	require.True(t, fips140.Enabled(), "Go FIPS 140 mode is not enabled")

	// fips140.Enabled is also true when the toolchain falls back to Go's own
	// FIPS module, so also check that OpenSSL loaded its FIPS provider.
	mac := hmac.New(sha256.New, []byte("load-the-crypto-backend"))
	_, err := mac.Write([]byte("canary"))
	require.NoError(t, err)
	mac.Sum(nil)

	maps, err := os.ReadFile("/proc/self/maps")
	require.NoError(t, err)
	for line := range strings.Lines(string(maps)) {
		fields := strings.Fields(line)
		if len(fields) >= 6 && fipsProviderPath.MatchString(fields[5]) {
			return
		}
	}
	require.Fail(t, "OpenSSL FIPS provider (ossl-modules/fips.so) is not loaded")
}

// setFIPSEnabled simulates FIPS mode on or off for the rest of the test. Tests
// that turn recordings on call it with false, so they still pass when the
// suite runs on a FIPS build (make test-fips).
func setFIPSEnabled(t *testing.T, enabled bool) {
	t.Helper()
	orig := fipsEnabled
	fipsEnabled = func() bool { return enabled }
	t.Cleanup(func() { fipsEnabled = orig })
}

func TestRecordingFeaturesDisabledInFIPSMode(t *testing.T) {
	cfg := &configuration{}
	cfg.SetDefaults()
	cfg.EnableRecordings = model.NewPointer(true)
	cfg.EnableTranscriptions = model.NewPointer(true)
	cfg.EnableLiveCaptions = model.NewPointer(true)

	t.Run("fips off", func(t *testing.T) {
		setFIPSEnabled(t, false)
		require.True(t, cfg.recordingsEnabled())
		require.True(t, cfg.transcriptionsEnabled())
		require.True(t, cfg.liveCaptionsEnabled())
	})

	t.Run("fips on", func(t *testing.T) {
		setFIPSEnabled(t, true)
		require.False(t, cfg.recordingsEnabled())
		require.False(t, cfg.transcriptionsEnabled())
		require.False(t, cfg.liveCaptionsEnabled())
	})
}

func TestGetClientConfigFIPS(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	defer mockAPI.AssertExpectations(t)
	mockAPI.On("GetLicense").Return(&model.License{SkuShortName: "enterprise"})
	mockAPI.On("GetConfig").Return(&model.Config{})

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{API: mockAPI},
		licenseChecker:   enterprise.NewLicenseChecker(mockAPI),
	}
	cfg := p.getConfiguration()
	cfg.EnableRecordings = model.NewPointer(true)
	cfg.EnableTranscriptions = model.NewPointer(true)
	cfg.EnableLiveCaptions = model.NewPointer(true)

	t.Run("fips off", func(t *testing.T) {
		setFIPSEnabled(t, false)
		clientCfg := p.getClientConfig(cfg)
		require.False(t, clientCfg.FIPSEnabled)
		require.True(t, *clientCfg.EnableRecordings)
		require.True(t, *clientCfg.EnableTranscriptions)
		require.True(t, *clientCfg.EnableLiveCaptions)
	})

	t.Run("fips off sends the stored values unchanged", func(t *testing.T) {
		setFIPSEnabled(t, false)
		stored := cfg.Clone()
		stored.EnableRecordings = model.NewPointer(false)
		clientCfg := p.getClientConfig(stored)
		require.False(t, *clientCfg.EnableRecordings)
		require.True(t, *clientCfg.EnableTranscriptions)
		require.True(t, *clientCfg.EnableLiveCaptions)
	})

	t.Run("fips on", func(t *testing.T) {
		setFIPSEnabled(t, true)
		clientCfg := p.getClientConfig(cfg)
		require.True(t, clientCfg.FIPSEnabled)
		require.False(t, *clientCfg.EnableRecordings)
		require.False(t, *clientCfg.EnableTranscriptions)
		require.False(t, *clientCfg.EnableLiveCaptions)

		// The stored setting is kept, so turning FIPS off restores it.
		require.True(t, *cfg.EnableRecordings)
	})
}

func TestHandleRecordingActionFIPS(t *testing.T) {
	setFIPSEnabled(t, true)

	mockAPI := &pluginMocks.MockAPI{}
	defer mockAPI.AssertExpectations(t)

	userID := model.NewId()
	callID := model.NewId()

	mockAPI.On("HasPermissionToChannel", userID, callID, model.PermissionReadChannel).Return(true)
	mockAPI.On("GetConfig").Return(&model.Config{})
	mockAPI.On("GetLicense").Return(&model.License{SkuShortName: "enterprise"})
	mockAPI.On("LogDebug", "handleRecordingAction",
		"origin", mock.AnythingOfType("string"), mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything).Maybe()

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{API: mockAPI},
		licenseChecker:   enterprise.NewLicenseChecker(mockAPI),
	}
	p.getConfiguration().EnableRecordings = model.NewPointer(true)

	r := httptest.NewRequest(http.MethodPost, "/calls/"+callID+"/recording/start", nil)
	r.Header.Set("Mattermost-User-Id", userID)
	r = mux.SetURLVars(r, map[string]string{"call_id": callID, "action": "start"})
	w := httptest.NewRecorder()

	p.handleRecordingAction(w, r)

	resp := w.Result()
	defer resp.Body.Close()
	require.Equal(t, http.StatusForbidden, resp.StatusCode)

	var res httpResponse
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
	require.Equal(t, errFIPSRecordingsUnavailable, res.Msg)
}

func TestOnActivateLogsFIPSMode(t *testing.T) {
	for _, fips := range []bool{false, true} {
		setFIPSEnabled(t, fips)
		t.Setenv("MM_CALLS_DISABLE", "")

		mockAPI := &pluginMocks.MockAPI{}
		mockAPI.On("LogDebug", "activating", "origin", mock.AnythingOfType("string")).Maybe()
		mockAPI.On("GetConfig").Return(&model.Config{}).Once()
		mockAPI.On("LogInfo", "FIPS mode status", "origin", mock.AnythingOfType("string"), "fips_mode", fips).Once()
		// Stop activation right after the FIPS log line.
		mockAPI.On("GetBundlePath").Return("", errors.New("no bundle")).Once()

		p := &Plugin{MattermostPlugin: plugin.MattermostPlugin{API: mockAPI}}
		require.EqualError(t, p.OnActivate(), "failed to get bundle path: no bundle")
		mockAPI.AssertExpectations(t)
	}
}
