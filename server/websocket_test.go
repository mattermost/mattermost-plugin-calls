// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"testing"

	"github.com/mattermost/mattermost-plugin-calls/server/cluster"

	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"
	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/stretchr/testify/require"
)

func TestWebSocketBroadcastToModel(t *testing.T) {
	t.Run("nil/empty", func(t *testing.T) {
		var wsb *WebSocketBroadcast
		require.Nil(t, wsb.ToModel())

		wsb = &WebSocketBroadcast{}
		require.NotNil(t, wsb.ToModel())
		require.Empty(t, wsb.ToModel())
	})

	t.Run("not empty", func(t *testing.T) {
		wsb := &WebSocketBroadcast{
			ChannelID:           "channelID",
			UserID:              "userID",
			ConnectionID:        "connID",
			ReliableClusterSend: true,
			OmitUsers: map[string]bool{
				"userA": true,
				"userB": true,
			},
			UserIDs: []string{
				"userC",
				"userD",
			},
		}
		require.Equal(t, &model.WebsocketBroadcast{
			ChannelId:           wsb.ChannelID,
			UserId:              wsb.UserID,
			ConnectionId:        wsb.ConnectionID,
			ReliableClusterSend: wsb.ReliableClusterSend,
			OmitUsers:           wsb.OmitUsers,
		}, wsb.ToModel())
	})
}

func TestPublishWebSocketEvent(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
		metrics:           mockMetrics,
	}

	callChannelID := model.NewId()
	botUserID := model.NewId()

	t.Run("bot", func(t *testing.T) {
		p.botID = botUserID
		p.botSession = &model.Session{
			UserId: botUserID,
		}
		defer func() {
			p.botID = ""
			p.botSession = nil
		}()

		t.Run("wsEventUserJoined/wsEventUserLeft", func(t *testing.T) {
			p.publishWebSocketEvent(wsEventUserJoined, map[string]any{
				"user_id": botUserID,
			}, nil)

			p.publishWebSocketEvent(wsEventUserLeft, map[string]any{
				"user_id": botUserID,
			}, nil)

			mockMetrics.AssertNotCalled(t, "IncWebSocketEvent")
			mockAPI.AssertNotCalled(t, "PublishWebSocketEvent")
		})

		t.Run("broadcast", func(_ *testing.T) {
			defer mockAPI.AssertExpectations(t)
			defer mockMetrics.AssertExpectations(t)

			data := map[string]any{}
			bc := &WebSocketBroadcast{
				ChannelID: callChannelID,
			}

			mockMetrics.On("IncWebSocketEvent", "out", wsEventUserScreenOn).Twice()

			mockAPI.On("PublishWebSocketEvent", wsEventUserScreenOn, map[string]any{
				"channelID": callChannelID,
			}, &model.WebsocketBroadcast{
				UserId: botUserID,
			}).Once()

			mockAPI.On("PublishWebSocketEvent", wsEventUserScreenOn, map[string]any{
				"channelID": callChannelID,
			}, &model.WebsocketBroadcast{
				ChannelId: callChannelID,
				OmitUsers: map[string]bool{botUserID: true},
			}).Once()

			p.publishWebSocketEvent(wsEventUserScreenOn, data, bc)
		})

		t.Run("specified users, including bot", func(_ *testing.T) {
			defer mockAPI.AssertExpectations(t)
			defer mockMetrics.AssertExpectations(t)

			data := map[string]any{}
			bc := &WebSocketBroadcast{
				ChannelID: callChannelID,
				UserIDs: []string{
					"userA",
					"userB",
					botUserID,
				},
			}

			// Event to bot
			mockAPI.On("PublishWebSocketEvent", wsEventUserReacted, data, &model.WebsocketBroadcast{
				UserId: botUserID,
			}).Once()

			// Event to userA
			mockAPI.On("PublishWebSocketEvent", wsEventUserReacted, data, &model.WebsocketBroadcast{
				ChannelId: callChannelID,
				UserId:    "userA",
				OmitUsers: map[string]bool{
					botUserID: true,
				},
			}).Once()

			// Event to userB
			mockAPI.On("PublishWebSocketEvent", wsEventUserReacted, data, &model.WebsocketBroadcast{
				ChannelId: callChannelID,
				UserId:    "userB",
				OmitUsers: map[string]bool{
					botUserID: true,
				},
			}).Once()

			mockMetrics.On("IncWebSocketEvent", "out", wsEventUserReacted).Times(2)

			p.publishWebSocketEvent(wsEventUserReacted, data, bc)
		})
	})

	t.Run("connection specific", func(_ *testing.T) {
		defer mockAPI.AssertExpectations(t)
		defer mockMetrics.AssertExpectations(t)

		data := map[string]any{
			"session_id": "userSessionID",
		}
		bc := &WebSocketBroadcast{
			ConnectionID: "userConnID",
		}

		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserScreenOn).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserScreenOn, map[string]any{
			"session_id": "userSessionID",
		}, &model.WebsocketBroadcast{
			ConnectionId: "userConnID",
		}).Once()

		p.publishWebSocketEvent(wsEventUserScreenOn, data, bc)
	})

	t.Run("specified users", func(_ *testing.T) {
		defer mockAPI.AssertExpectations(t)
		defer mockMetrics.AssertExpectations(t)

		data := map[string]any{}
		bc := &WebSocketBroadcast{
			ChannelID: callChannelID,
			UserIDs: []string{
				"userA",
				"userC",
				"userD",
			},
		}
		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserScreenOn).Once()

		mockAPI.On("PublishWebSocketEvent", wsEventUserScreenOn, data, &model.WebsocketBroadcast{
			ChannelId: callChannelID,
			UserId:    "userA",
		}).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserScreenOn, data, &model.WebsocketBroadcast{
			ChannelId: callChannelID,
			UserId:    "userC",
		}).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserScreenOn, data, &model.WebsocketBroadcast{
			ChannelId: callChannelID,
			UserId:    "userD",
		}).Once()

		p.publishWebSocketEvent(wsEventUserScreenOn, data, bc)
	})
}
