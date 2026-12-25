// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"golang.org/x/time/rate"

	"github.com/mattermost/mattermost-plugin-calls/server/cluster"
	"github.com/mattermost/mattermost-plugin-calls/server/enterprise"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestHandleGetLiveKitToken(t *testing.T) {
	setupPlugin := func(t *testing.T) (*Plugin, *pluginMocks.MockAPI, *serverMocks.MockMetrics) {
		t.Helper()

		mockAPI := &pluginMocks.MockAPI{}
		mockMetrics := &serverMocks.MockMetrics{}

		store, tearDown := NewTestStore(t)
		t.Cleanup(tearDown)

		p := &Plugin{
			MattermostPlugin:  plugin.MattermostPlugin{API: mockAPI},
			metrics:           mockMetrics,
			apiLimiters:       map[string]*rate.Limiter{},
			callsClusterLocks: map[string]*cluster.Mutex{},
			store:             store,
		}
		p.licenseChecker = enterprise.NewLicenseChecker(p.API)

		mockMetrics.On("Handler").Return(nil).Once()
		mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64")).Maybe()
		mockAPI.On("GetConfig").Return(&model.Config{}, nil)
		mockAPI.On("GetLicense").Return(&model.License{SkuShortName: "enterprise"}, nil)

		// Audit log.
		mockAPI.On("LogDebug", "handleGetLiveKitToken",
			"origin", mock.AnythingOfType("string"), mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything).Maybe()

		// DM video defaults to on, which makes the handler look up the channel. Pin it off
		// so these cases don't need a GetChannel mock; camera grants are tested on their own.
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableDMVideo = model.NewPointer(false)
		p.configuration = cfg

		return p, mockAPI, mockMetrics
	}

	// createActiveCall persists an active calls row in the given channel and
	// returns its ID, which callers can wire into a calls_v2_sessions row.
	createActiveCall := func(t *testing.T, p *Plugin, channelID string) string {
		t.Helper()
		callID := model.NewId()
		postID := model.NewId()
		createPost(t, p.store, postID, model.NewId(), channelID)
		require.NoError(t, p.store.CreateCall(&public.Call{
			ID:        callID,
			CreateAt:  time.Now().UnixMilli(),
			StartAt:   time.Now().UnixMilli(),
			ChannelID: channelID,
			PostID:    postID,
			ThreadID:  model.NewId(),
			OwnerID:   model.NewId(),
			Props:     public.CallProps{NodeID: "test-node"},
		}))
		return callID
	}

	// createCallSession persists a calls_v2_sessions row. The row's ID is the
	// originalConnID — exactly what the LiveKit client sends as session_id.
	createCallSession := func(t *testing.T, p *Plugin, sessionID, userID, callID string) {
		t.Helper()
		if callID == "" {
			callID = model.NewId()
		}
		require.NoError(t, p.store.CreateCallSession(&public.CallSession{
			ID:     sessionID,
			CallID: callID,
			UserID: userID,
			JoinAt: time.Now().UnixMilli(),
		}))
	}

	setLiveKitConfig := func(p *Plugin) {
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.LiveKitURL = "wss://lk.example.com"
		cfg.LiveKitAPIKey = "testkey"
		cfg.LiveKitAPISecret = testLiveKitAPISecret
		cfg.EnableDMVideo = model.NewPointer(false)
		p.configuration = cfg
	}

	t.Run("missing channel_id", func(t *testing.T) {
		p, _, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/livekit-token", nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusBadRequest, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "channel_id is required", res.Msg)
	})

	t.Run("missing session_id", func(t *testing.T) {
		p, _, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s", channelID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusBadRequest, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "session_id is required", res.Msg)
	})

	t.Run("no channel permission", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(false).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "Forbidden", res.Msg)
	})

	t.Run("session_id not found", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "Forbidden", res.Msg)
	})

	t.Run("session_id owned by different user", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		otherUserID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		createCallSession(t, p, sessionID, otherUserID, "")

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "Forbidden", res.Msg)
	})

	t.Run("session belongs to a different channel's call", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		requestedChannelID := model.NewId()
		otherChannelID := model.NewId()
		sessionID := model.NewId()

		// The session belongs to a call in otherChannelID, but the client is
		// asking for a token scoped to requestedChannelID.
		otherCallID := createActiveCall(t, p, otherChannelID)
		_ = createActiveCall(t, p, requestedChannelID)
		createCallSession(t, p, sessionID, userID, otherCallID)

		mockAPI.On("HasPermissionToChannel", userID, requestedChannelID, model.PermissionReadChannel).Return(true).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", requestedChannelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "Forbidden", res.Msg)
	})

	t.Run("no active call in channel", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		createCallSession(t, p, sessionID, userID, "")

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "Forbidden", res.Msg)
	})

	t.Run("db error returns 500", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		// Close the store to force a DB error on lookup. This is distinct
		// from a missing session (ErrNotFound) and must surface as 500.
		require.NoError(t, p.store.Close())

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()
		mockAPI.On("LogError", "failed to get call session",
			mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything).Maybe()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusInternalServerError, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "Internal server error", res.Msg)
	})

	t.Run("livekit not configured", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		callID := createActiveCall(t, p, channelID)
		createCallSession(t, p, sessionID, userID, callID)

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()
		mockAPI.On("LoadPluginConfiguration", mock.AnythingOfType("*main.configuration")).Return(nil).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusInternalServerError, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "LiveKit is not configured", res.Msg)
	})

	t.Run("get user error", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		setLiveKitConfig(p)
		callID := createActiveCall(t, p, channelID)
		createCallSession(t, p, sessionID, userID, callID)

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()
		mockAPI.On("GetUser", userID).Return(nil, &model.AppError{Message: "user not found"}).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusInternalServerError, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Contains(t, res.Msg, "user not found")
	})

	t.Run("success", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		setLiveKitConfig(p)
		callID := createActiveCall(t, p, channelID)
		createCallSession(t, p, sessionID, userID, callID)

		user := &model.User{
			Id:        userID,
			Username:  "testuser",
			FirstName: "Test",
			LastName:  "User",
		}

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()
		mockAPI.On("GetUser", userID).Return(user, nil).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusOK, resp.StatusCode)

		var tokenResp map[string]string
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&tokenResp))
		require.Equal(t, "wss://lk.example.com", tokenResp["url"])
		require.NotEmpty(t, tokenResp["token"])

		verifier, err := auth.ParseAPIToken(tokenResp["token"])
		require.NoError(t, err)
		require.Equal(t, "testkey", verifier.APIKey())
		require.Equal(t, userID+"___"+sessionID, verifier.Identity())

		_, claims, err := verifier.Verify(testLiveKitAPISecret)
		require.NoError(t, err)
		require.Equal(t, userID, claims.Name)
		require.NotNil(t, claims.Video)
		require.True(t, claims.Video.RoomJoin)
		require.Equal(t, channelID, claims.Video.Room)
		require.True(t, claims.Video.GetCanUpdateOwnMetadata())
		require.False(t, claims.Video.GetCanPublishSource(livekit.TrackSource_CAMERA))
		require.Empty(t, claims.Metadata)
	})

	t.Run("camera grant follows the video settings", func(t *testing.T) {
		tcs := []struct {
			name        string
			enabled     bool
			multi       bool
			channelType model.ChannelType
			callType    string
			unlicensed  bool
			sku         string
			expected    bool
		}{
			{"setting on, DM", true, false, model.ChannelTypeDirect, "", false, "", true},
			{"setting on, DM phone call", true, false, model.ChannelTypeDirect, callTypePhone, false, "", false},
			{"setting on, group message", true, false, model.ChannelTypeGroup, "", false, "", false},
			{"setting on, channel", true, false, model.ChannelTypeOpen, "", false, "", false},
			{"setting off, DM", false, false, model.ChannelTypeDirect, "", false, "", false},
			// DM video needs no licence.
			{"setting on, DM, unlicensed", true, false, model.ChannelTypeDirect, "", true, "", true},
			{"setting on, channel, unlicensed", true, false, model.ChannelTypeOpen, "", true, "", false},
			{"setting off, DM, unlicensed", false, false, model.ChannelTypeDirect, "", true, "", false},
			// Multi-party video needs Enterprise Advanced.
			{"multi-party on, group message, advanced", false, true, model.ChannelTypeGroup, "", false, "advanced", true},
			{"multi-party on, channel, advanced", false, true, model.ChannelTypeOpen, "", false, "advanced", true},
			{"multi-party on, channel, unlicensed", false, true, model.ChannelTypeOpen, "", true, "", false},
			{"multi-party on, DM, DM video off", false, true, model.ChannelTypeDirect, "", false, "advanced", false},
			{"multi-party on, channel, professional", false, true, model.ChannelTypeOpen, "", false, "professional", false},
		}

		for _, tc := range tcs {
			t.Run(tc.name, func(t *testing.T) {
				p, mockAPI, _ := setupPlugin(t)
				defer ResetTestStore(t, p.store)
				apiRouter := p.newAPIRouter()

				userID := model.NewId()
				channelID := model.NewId()
				sessionID := model.NewId()
				callID := model.NewId()
				postID := model.NewId()

				setLiveKitConfig(p)
				p.configuration.EnableDMVideo = model.NewPointer(tc.enabled)
				p.configuration.EnableMultiPartyVideo = model.NewPointer(tc.multi)
				if tc.unlicensed {
					mockAPI.ExpectedCalls = filterCalls(mockAPI.ExpectedCalls, "GetLicense")
					mockAPI.On("GetLicense").Return((*model.License)(nil))
				}
				if tc.sku != "" {
					mockAPI.ExpectedCalls = filterCalls(mockAPI.ExpectedCalls, "GetLicense")
					mockAPI.On("GetLicense").Return(&model.License{SkuShortName: tc.sku})
				}

				createPost(t, p.store, postID, userID, channelID)
				require.NoError(t, p.store.CreateCall(&public.Call{
					ID:        callID,
					CreateAt:  time.Now().UnixMilli(),
					StartAt:   time.Now().UnixMilli(),
					ChannelID: channelID,
					PostID:    postID,
					ThreadID:  model.NewId(),
					OwnerID:   userID,
					Props:     public.CallProps{NodeID: "test-node", Type: tc.callType},
				}))
				createCallSession(t, p, sessionID, userID, callID)

				mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()
				mockAPI.On("GetUser", userID).Return(&model.User{Id: userID}, nil).Once()
				if tc.enabled || tc.multi {
					mockAPI.On("GetChannel", channelID).Return(&model.Channel{Id: channelID, Type: tc.channelType}, nil).Once()
				}

				w := httptest.NewRecorder()
				r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
				r.Header.Set("Mattermost-User-Id", userID)
				apiRouter.ServeHTTP(w, r)

				resp := w.Result()
				require.Equal(t, http.StatusOK, resp.StatusCode)

				var tokenResp map[string]string
				require.NoError(t, json.NewDecoder(resp.Body).Decode(&tokenResp))
				verifier, err := auth.ParseAPIToken(tokenResp["token"])
				require.NoError(t, err)
				_, claims, err := verifier.Verify(testLiveKitAPISecret)
				require.NoError(t, err)
				require.Equal(t, tc.expected, claims.Video.GetCanPublishSource(livekit.TrackSource_CAMERA))
				require.True(t, claims.Video.GetCanPublishSource(livekit.TrackSource_MICROPHONE))

				expectedGetChannelCalls := 0
				if tc.enabled || tc.multi {
					expectedGetChannelCalls = 1
				}
				mockAPI.AssertNumberOfCalls(t, "GetChannel", expectedGetChannelCalls)
			})
		}
	})

	t.Run("channel lookup failure issues a token without camera", func(t *testing.T) {
		p, mockAPI, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		userID := model.NewId()
		channelID := model.NewId()
		sessionID := model.NewId()

		setLiveKitConfig(p)
		p.configuration.EnableDMVideo = model.NewPointer(true)
		callID := createActiveCall(t, p, channelID)
		createCallSession(t, p, sessionID, userID, callID)

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()
		mockAPI.On("GetUser", userID).Return(&model.User{Id: userID}, nil).Once()
		mockAPI.On("GetChannel", channelID).Return(nil, &model.AppError{Message: "boom"}).Once()
		mockAPI.On("LogWarn", "failed to get channel, issuing token without camera",
			"origin", mock.AnythingOfType("string"), "err", mock.AnythingOfType("string"), "channel_id", channelID).Once()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s&session_id=%s", channelID, sessionID), nil)
		r.Header.Set("Mattermost-User-Id", userID)
		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusOK, resp.StatusCode)

		var tokenResp map[string]string
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&tokenResp))
		verifier, err := auth.ParseAPIToken(tokenResp["token"])
		require.NoError(t, err)
		_, claims, err := verifier.Verify(testLiveKitAPISecret)
		require.NoError(t, err)
		require.False(t, claims.Video.GetCanPublishSource(livekit.TrackSource_CAMERA))
		require.True(t, claims.Video.GetCanPublishSource(livekit.TrackSource_MICROPHONE))
		mockAPI.AssertNumberOfCalls(t, "GetChannel", 1)
		mockAPI.AssertNumberOfCalls(t, "LogWarn", 1)
	})

	t.Run("unauthenticated", func(t *testing.T) {
		p, _, _ := setupPlugin(t)
		apiRouter := p.newAPIRouter()

		channelID := model.NewId()

		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", fmt.Sprintf("/livekit-token?channel_id=%s", channelID), nil)

		apiRouter.ServeHTTP(w, r)

		resp := w.Result()
		require.Equal(t, http.StatusUnauthorized, resp.StatusCode)
	})
}

func TestMintLiveKitTokenBotDataGrant(t *testing.T) {
	botID := model.NewId()

	mint := func(t *testing.T, liveCaptions bool) *auth.ClaimGrants {
		t.Helper()
		setFIPSEnabled(t, false)

		mockAPI := &pluginMocks.MockAPI{}
		mockAPI.On("GetUser", botID).Return(&model.User{Id: botID}, nil)

		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.LiveKitURL = "wss://lk.example.com"
		cfg.LiveKitAPIKey = "testkey"
		cfg.LiveKitAPISecret = testLiveKitAPISecret
		if liveCaptions {
			cfg.EnableLiveCaptions = model.NewPointer(true)
			cfg.EnableRecordings = model.NewPointer(true)
			cfg.EnableTranscriptions = model.NewPointer(true)
		}

		p := &Plugin{
			MattermostPlugin: plugin.MattermostPlugin{API: mockAPI},
			botID:            botID,
			configuration:    cfg,
		}
		require.Equal(t, liveCaptions, cfg.liveCaptionsEnabled())

		token, _, err := p.mintLiveKitToken(botID, model.NewId(), model.NewId(), true)
		require.NoError(t, err)

		verifier, err := auth.ParseAPIToken(token)
		require.NoError(t, err)
		_, claims, err := verifier.Verify(testLiveKitAPISecret)
		require.NoError(t, err)
		require.NotNil(t, claims.Video)
		return claims
	}

	t.Run("live captions off", func(t *testing.T) {
		claims := mint(t, false)
		require.False(t, claims.Video.GetCanPublishData())
		require.False(t, claims.Video.GetCanPublish())
		require.True(t, claims.Video.GetCanSubscribe())
		require.False(t, claims.Video.GetCanUpdateOwnMetadata())
		require.Empty(t, claims.Video.CanPublishSources)
	})

	t.Run("live captions on", func(t *testing.T) {
		claims := mint(t, true)
		require.True(t, claims.Video.GetCanPublishData())
		// Data only: media publishing and metadata updates stay off.
		require.False(t, claims.Video.GetCanPublish())
		require.True(t, claims.Video.GetCanSubscribe())
		require.False(t, claims.Video.GetCanUpdateOwnMetadata())
	})
}

func TestMintLiveKitTokenPublishSources(t *testing.T) {
	userID := model.NewId()

	mint := func(t *testing.T, allowCamera bool) *auth.ClaimGrants {
		t.Helper()

		mockAPI := &pluginMocks.MockAPI{}
		mockAPI.On("GetUser", userID).Return(&model.User{Id: userID}, nil)

		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.LiveKitURL = "wss://lk.example.com"
		cfg.LiveKitAPIKey = "testkey"
		cfg.LiveKitAPISecret = testLiveKitAPISecret

		p := &Plugin{
			MattermostPlugin: plugin.MattermostPlugin{API: mockAPI},
			botID:            model.NewId(),
			configuration:    cfg,
		}

		token, _, err := p.mintLiveKitToken(userID, model.NewId(), model.NewId(), allowCamera)
		require.NoError(t, err)

		verifier, err := auth.ParseAPIToken(token)
		require.NoError(t, err)
		_, claims, err := verifier.Verify(testLiveKitAPISecret)
		require.NoError(t, err)
		require.NotNil(t, claims.Video)
		return claims
	}

	t.Run("camera not allowed", func(t *testing.T) {
		claims := mint(t, false)
		require.Equal(t, []livekit.TrackSource{
			livekit.TrackSource_MICROPHONE,
			livekit.TrackSource_SCREEN_SHARE,
			livekit.TrackSource_SCREEN_SHARE_AUDIO,
		}, claims.Video.GetCanPublishSources())
		require.True(t, claims.Video.GetCanPublishSource(livekit.TrackSource_MICROPHONE))
		require.False(t, claims.Video.GetCanPublishSource(livekit.TrackSource_CAMERA))
		require.True(t, claims.Video.GetCanUpdateOwnMetadata())
	})

	t.Run("camera allowed", func(t *testing.T) {
		claims := mint(t, true)
		require.Equal(t, []livekit.TrackSource{
			livekit.TrackSource_MICROPHONE,
			livekit.TrackSource_SCREEN_SHARE,
			livekit.TrackSource_SCREEN_SHARE_AUDIO,
			livekit.TrackSource_CAMERA,
		}, claims.Video.GetCanPublishSources())
		require.True(t, claims.Video.GetCanPublishSource(livekit.TrackSource_CAMERA))
	})
}

func TestConfigurationCameraAllowed(t *testing.T) {
	tcs := []struct {
		name        string
		dm          bool
		multi       bool
		licensed    bool
		channelType model.ChannelType
		callType    string
		expected    bool
	}{
		{"DM video on, DM", true, false, true, model.ChannelTypeDirect, "", true},
		{"DM video on, DM phone call", true, false, true, model.ChannelTypeDirect, callTypePhone, false},
		{"multi-party video on, DM", false, true, true, model.ChannelTypeDirect, "", false},
		{"multi-party video on, group message", false, true, true, model.ChannelTypeGroup, "", true},
		{"multi-party video on, public channel", false, true, true, model.ChannelTypeOpen, "", true},
		{"multi-party video on, private channel", false, true, true, model.ChannelTypePrivate, "", true},
		{"multi-party video on, group message phone call", false, true, true, model.ChannelTypeGroup, callTypePhone, false},
		{"multi-party video on, public channel, unlicensed", false, true, false, model.ChannelTypeOpen, "", false},
		{"DM video on, public channel", true, false, true, model.ChannelTypeOpen, "", false},
		{"both off, group message", false, false, true, model.ChannelTypeGroup, "", false},
	}

	for _, tc := range tcs {
		t.Run(tc.name, func(t *testing.T) {
			cfg := &configuration{}
			cfg.SetDefaults()
			cfg.EnableDMVideo = model.NewPointer(tc.dm)
			cfg.EnableMultiPartyVideo = model.NewPointer(tc.multi)
			require.Equal(t, tc.expected, cfg.cameraAllowed(tc.channelType, tc.callType, tc.licensed))
		})
	}

	t.Run("unset defaults to on", func(t *testing.T) {
		cfg := &configuration{}
		// A nil value (defaults not applied) still fails closed.
		require.False(t, cfg.cameraAllowed(model.ChannelTypeDirect, "", true))
		require.False(t, cfg.cameraAllowed(model.ChannelTypeOpen, "", true))
		cfg.SetDefaults()
		require.True(t, cfg.cameraAllowed(model.ChannelTypeDirect, "", true))
		require.False(t, cfg.cameraAllowed(model.ChannelTypeOpen, "", true))
	})
}

func TestHandlePhoneCall(t *testing.T) {
	setupPlugin := func(t *testing.T) (*Plugin, *pluginMocks.MockAPI) {
		t.Helper()
		mockAPI := &pluginMocks.MockAPI{}
		mockMetrics := &serverMocks.MockMetrics{}

		p := &Plugin{
			MattermostPlugin:  plugin.MattermostPlugin{API: mockAPI},
			metrics:           mockMetrics,
			apiLimiters:       map[string]*rate.Limiter{},
			callsClusterLocks: map[string]*cluster.Mutex{},
		}
		p.licenseChecker = enterprise.NewLicenseChecker(p.API)

		mockMetrics.On("Handler").Return(nil)
		mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64")).Maybe()
		mockAPI.On("GetConfig").Return(&model.Config{}, nil)
		mockAPI.On("GetLicense").Return(&model.License{SkuShortName: "advanced"}).Maybe()
		mockAPI.On("LogDebug", "handlePhoneCall",
			"origin", mock.AnythingOfType("string"), mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything).Maybe()

		return p, mockAPI
	}

	doRequest := func(t *testing.T, p *Plugin, number string) *http.Response {
		t.Helper()
		apiRouter := p.newAPIRouter()
		body, err := json.Marshal(map[string]string{"number": number})
		require.NoError(t, err)
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/phone-call", bytes.NewReader(body))
		r.Header.Set("Mattermost-User-Id", model.NewId())
		apiRouter.ServeHTTP(w, r)
		return w.Result()
	}

	t.Run("number required", func(t *testing.T) {
		p, _ := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableSIPOutbound = model.NewPointer(true)
		cfg.LiveKitSIPOutboundTrunkID = "ST_test"
		p.configuration = cfg

		resp := doRequest(t, p, "")
		require.Equal(t, http.StatusBadRequest, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "number is required", res.Msg)
		require.Equal(t, errIDInvalidNumber, res.ErrID)
	})

	t.Run("unlicensed rejects with license error", func(t *testing.T) {
		for name, license := range map[string]*model.License{
			"nil":          nil,
			"professional": {SkuShortName: "professional"},
			"enterprise":   {SkuShortName: "enterprise"},
		} {
			t.Run(name, func(t *testing.T) {
				p, mockAPI := setupPlugin(t)
				mockAPI.ExpectedCalls = filterCalls(mockAPI.ExpectedCalls, "GetLicense")
				mockAPI.On("GetLicense").Return(license)
				mockAPI.On("LogWarn", mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything).Maybe()
				cfg := &configuration{}
				cfg.SetDefaults()
				cfg.EnableSIPOutbound = model.NewPointer(true)
				cfg.LiveKitSIPOutboundTrunkID = "ST_test"
				p.configuration = cfg

				resp := doRequest(t, p, "+14155551234")
				require.Equal(t, http.StatusForbidden, resp.StatusCode)
				var res httpResponse
				require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
				require.Equal(t, errIDSIPLicenseRequired, res.ErrID)
			})
		}
	})

	t.Run("developer mode bypasses license check", func(t *testing.T) {
		p, mockAPI := setupPlugin(t)
		mockAPI.ExpectedCalls = filterCalls(mockAPI.ExpectedCalls, "GetLicense", "GetConfig")
		mockAPI.On("GetLicense").Return((*model.License)(nil))
		mockAPI.On("GetConfig").Return(&model.Config{ServiceSettings: model.ServiceSettings{
			EnableDeveloper: model.NewPointer(true),
			EnableTesting:   model.NewPointer(true),
		}}, nil)
		cfg := &configuration{}
		cfg.SetDefaults() // outbound disabled: reaching that check means the license passed
		p.configuration = cfg

		resp := doRequest(t, p, "+14155551234")
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, errIDOutboundDisabled, res.ErrID)
	})

	t.Run("disabled toggle rejects even with trunk configured", func(t *testing.T) {
		p, _ := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults() // EnableSIPOutbound defaults to false
		cfg.LiveKitSIPOutboundTrunkID = "ST_test"
		p.configuration = cfg

		resp := doRequest(t, p, "+14155551234")
		require.Equal(t, http.StatusBadRequest, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "outbound dialing is disabled. Enable it in the admin console.", res.Msg)
		require.Equal(t, errIDOutboundDisabled, res.ErrID)
	})

	t.Run("enabled but no trunk configured", func(t *testing.T) {
		p, _ := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableSIPOutbound = model.NewPointer(true) // trunk left empty
		p.configuration = cfg

		resp := doRequest(t, p, "+14155551234")
		require.Equal(t, http.StatusBadRequest, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "outbound dialing is not configured. Check the SIP outbound settings in the admin console.", res.Msg)
		require.Equal(t, errIDOutboundNotConfigured, res.ErrID)
	})

	t.Run("allowlist disabled passes all numbers", func(t *testing.T) {
		p, mockAPI := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableSIPOutbound = model.NewPointer(true)
		cfg.LiveKitSIPOutboundTrunkID = "ST_test"
		// EnableSIPOutboundAllowlist defaults to false
		p.configuration = cfg

		mockAPI.On("GetDirectChannel", mock.AnythingOfType("string"), mock.AnythingOfType("string")).
			Return(nil, &model.AppError{Message: "bot not initialized"})
		mockAPI.On("GetBotIconImage", mock.AnythingOfType("string")).Return(nil, false)
		mockAPI.On("LogError", mock.Anything, mock.Anything, mock.Anything).Maybe()

		// Reaches bot-lookup stage, not rejected by allowlist.
		resp := doRequest(t, p, "+19995550000")
		require.NotEqual(t, http.StatusForbidden, resp.StatusCode)
	})

	t.Run("allowlist enabled rejects unlisted number", func(t *testing.T) {
		p, _ := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableSIPOutbound = model.NewPointer(true)
		cfg.LiveKitSIPOutboundTrunkID = "ST_test"
		cfg.EnableSIPOutboundAllowlist = model.NewPointer(true)
		cfg.SIPOutboundAllowlist = "+14155551234"
		p.configuration = cfg

		resp := doRequest(t, p, "+19995550000")
		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "number is not in the outbound calling allowlist", res.Msg)
		require.Equal(t, errIDSIPNumberNotAllowed, res.ErrID)
	})

	t.Run("allowlist enabled passes listed number", func(t *testing.T) {
		p, mockAPI := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableSIPOutbound = model.NewPointer(true)
		cfg.LiveKitSIPOutboundTrunkID = "ST_test"
		cfg.EnableSIPOutboundAllowlist = model.NewPointer(true)
		cfg.SIPOutboundAllowlist = "+14155551234\n+19995550000"
		p.configuration = cfg

		mockAPI.On("GetDirectChannel", mock.AnythingOfType("string"), mock.AnythingOfType("string")).
			Return(nil, &model.AppError{Message: "bot not initialized"})
		mockAPI.On("GetBotIconImage", mock.AnythingOfType("string")).Return(nil, false)
		mockAPI.On("LogError", mock.Anything, mock.Anything, mock.Anything).Maybe()

		// Passes allowlist, reaches bot-lookup stage.
		resp := doRequest(t, p, "+19995550000")
		require.NotEqual(t, http.StatusForbidden, resp.StatusCode)
	})

	t.Run("allowlist enabled empty list blocks all", func(t *testing.T) {
		p, _ := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableSIPOutbound = model.NewPointer(true)
		cfg.LiveKitSIPOutboundTrunkID = "ST_test"
		cfg.EnableSIPOutboundAllowlist = model.NewPointer(true)
		cfg.SIPOutboundAllowlist = ""
		p.configuration = cfg

		resp := doRequest(t, p, "+14155551234")
		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "number is not in the outbound calling allowlist", res.Msg)
		require.Equal(t, errIDSIPNumberNotAllowed, res.ErrID)
	})

	t.Run("non-member of allowed teams is rejected", func(t *testing.T) {
		p, mockAPI := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableSIPOutbound = model.NewPointer(true)
		cfg.LiveKitSIPOutboundTrunkID = "ST_test"
		cfg.LiveKitSIPOutboundAllowedTeams = "sales;engineering"
		p.configuration = cfg

		userID := model.NewId()
		mockAPI.On("GetTeamsForUser", userID).Return([]*model.Team{{Name: "finance"}}, nil)

		apiRouter := p.newAPIRouter()
		body, err := json.Marshal(map[string]string{"number": "+14155551234"})
		require.NoError(t, err)
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/phone-call", bytes.NewReader(body))
		r.Header.Set("Mattermost-User-Id", userID)
		apiRouter.ServeHTTP(w, r)
		resp := w.Result()

		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "user is not a member of a team permitted to place outbound calls", res.Msg)
		require.Equal(t, errIDSIPTeamNotAllowed, res.ErrID)
	})
}

func TestHandleAddPhoneCall(t *testing.T) {
	setupPlugin := func(t *testing.T) (*Plugin, *pluginMocks.MockAPI) {
		t.Helper()
		mockAPI := &pluginMocks.MockAPI{}
		mockMetrics := &serverMocks.MockMetrics{}

		p := &Plugin{
			MattermostPlugin:  plugin.MattermostPlugin{API: mockAPI},
			metrics:           mockMetrics,
			apiLimiters:       map[string]*rate.Limiter{},
			callsClusterLocks: map[string]*cluster.Mutex{},
		}
		p.licenseChecker = enterprise.NewLicenseChecker(p.API)

		mockMetrics.On("Handler").Return(nil)
		mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64")).Maybe()
		mockAPI.On("GetConfig").Return(&model.Config{}, nil)
		mockAPI.On("GetLicense").Return(&model.License{SkuShortName: "advanced"}).Maybe()
		mockAPI.On("LogDebug", "handleAddPhoneCall",
			"origin", mock.AnythingOfType("string"), mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything,
			mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything).Maybe()

		return p, mockAPI
	}

	doRequest := func(t *testing.T, p *Plugin, userID, number string) *http.Response {
		t.Helper()
		apiRouter := p.newAPIRouter()
		body, err := json.Marshal(map[string]string{"number": number})
		require.NoError(t, err)
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/add-phone-call", bytes.NewReader(body))
		r.Header.Set("Mattermost-User-Id", userID)
		apiRouter.ServeHTTP(w, r)
		return w.Result()
	}

	t.Run("non-member of allowed teams is rejected", func(t *testing.T) {
		p, mockAPI := setupPlugin(t)
		cfg := &configuration{}
		cfg.SetDefaults()
		cfg.EnableSIPOutbound = model.NewPointer(true)
		cfg.LiveKitSIPOutboundTrunkID = "ST_test"
		cfg.LiveKitSIPOutboundAllowedTeams = "sales;engineering"
		p.configuration = cfg

		userID := model.NewId()
		mockAPI.On("GetTeamsForUser", userID).Return([]*model.Team{{Name: "finance"}}, nil)

		resp := doRequest(t, p, userID, "+14155551234")
		require.Equal(t, http.StatusForbidden, resp.StatusCode)
		var res httpResponse
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&res))
		require.Equal(t, "user is not a member of a team permitted to place outbound calls", res.Msg)
		require.Equal(t, errIDSIPTeamNotAllowed, res.ErrID)
	})
}

func filterCalls(calls []*mock.Call, methods ...string) []*mock.Call {
	var out []*mock.Call
	for _, c := range calls {
		keep := true
		for _, m := range methods {
			if c.Method == m {
				keep = false
			}
		}
		if keep {
			out = append(out, c)
		}
	}
	return out
}
