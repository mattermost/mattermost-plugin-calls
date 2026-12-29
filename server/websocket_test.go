// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"fmt"
	"net/http"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/batching"
	"github.com/mattermost/mattermost-plugin-calls/server/cluster"
	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/enterprise"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"
	rtcMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/rtcd/service/rtc"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	rtcd "github.com/mattermost/rtcd/service"
	"github.com/mattermost/rtcd/service/rtc"

	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestHandleBotWSReconnect(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	defer mockAPI.AssertExpectations(t)
	defer mockMetrics.AssertExpectations(t)

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
		metrics:           mockMetrics,
	}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)
	p.store = store

	mockAPI.On("LogDebug", mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything)
	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil)
	mockMetrics.On("ObserveClusterMutexGrabTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveClusterMutexLockedTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64"))

	channelID := model.NewId()

	t.Run("no call ongoing", func(t *testing.T) {
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()
		err := p.handleBotWSReconnect("connID", "prevConnID", "originalConnID", channelID)
		require.NoError(t, err)
	})

	t.Run("no job", func(t *testing.T) {
		err := p.store.CreateCall(&public.Call{
			ID:        model.NewId(),
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   model.NewId(),
		})
		require.NoError(t, err)

		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		err = p.handleBotWSReconnect("connID", "prevConnID", "originalConnID", channelID)
		require.NoError(t, err)
	})

	t.Run("only recording job", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		call := &public.Call{
			ID:        model.NewId(),
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   model.NewId(),
		}
		err := p.store.CreateCall(call)
		require.NoError(t, err)

		err = p.store.CreateCallJob(&public.CallJob{
			ID:        model.NewId(),
			CallID:    call.ID,
			Type:      public.JobTypeRecording,
			CreatorID: model.NewId(),
			InitAt:    time.Now().UnixMilli(),
			StartAt:   time.Now().UnixMilli() + 1000,
			Props: public.CallJobProps{
				BotConnID: "prevConnID",
			},
		})
		require.NoError(t, err)

		cs, err := p.getCallState(channelID, true)
		require.NoError(t, err)

		require.Equal(t, "prevConnID", cs.Recording.Props.BotConnID)

		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		err = p.handleBotWSReconnect("connID", "prevConnID", "originalConnID", channelID)
		require.NoError(t, err)

		cs, err = p.getCallState(channelID, true)
		require.NoError(t, err)
		require.Equal(t, "connID", cs.Recording.Props.BotConnID)
	})

	t.Run("only transcribing job", func(t *testing.T) {
		defer ResetTestStore(t, p.store)
		call := &public.Call{
			ID:        model.NewId(),
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   model.NewId(),
		}
		err := p.store.CreateCall(call)
		require.NoError(t, err)

		err = p.store.CreateCallJob(&public.CallJob{
			ID:        model.NewId(),
			CallID:    call.ID,
			Type:      public.JobTypeTranscribing,
			CreatorID: model.NewId(),
			InitAt:    time.Now().UnixMilli(),
			StartAt:   time.Now().UnixMilli() + 1000,
			Props: public.CallJobProps{
				BotConnID: "prevConnID",
			},
		})
		require.NoError(t, err)

		cs, err := p.getCallState(channelID, true)
		require.NoError(t, err)

		require.Equal(t, "prevConnID", cs.Transcription.Props.BotConnID)

		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		err = p.handleBotWSReconnect("connID", "prevConnID", "originalConnID", channelID)
		require.NoError(t, err)

		cs, err = p.getCallState(channelID, true)
		require.NoError(t, err)
		require.Equal(t, "connID", cs.Transcription.Props.BotConnID)
	})

	t.Run("both jobs", func(t *testing.T) {
		defer ResetTestStore(t, p.store)

		call := &public.Call{
			ID:        model.NewId(),
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   model.NewId(),
		}
		err := p.store.CreateCall(call)
		require.NoError(t, err)

		err = p.store.CreateCallJob(&public.CallJob{
			ID:        model.NewId(),
			CallID:    call.ID,
			Type:      public.JobTypeRecording,
			CreatorID: model.NewId(),
			InitAt:    time.Now().UnixMilli(),
			StartAt:   time.Now().UnixMilli() + 1000,
			Props: public.CallJobProps{
				BotConnID: "prevRecordingBotConnID",
			},
		})
		require.NoError(t, err)

		err = p.store.CreateCallJob(&public.CallJob{
			ID:        model.NewId(),
			CallID:    call.ID,
			Type:      public.JobTypeTranscribing,
			CreatorID: model.NewId(),
			InitAt:    time.Now().UnixMilli(),
			StartAt:   time.Now().UnixMilli() + 1000,
			Props: public.CallJobProps{
				BotConnID: "prevTranscribingBotConnID",
			},
		})
		require.NoError(t, err)

		t.Run("recording", func(t *testing.T) {
			cs, err := p.getCallState(channelID, true)
			require.NoError(t, err)
			require.Equal(t, "prevRecordingBotConnID", cs.Recording.Props.BotConnID)

			mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

			err = p.handleBotWSReconnect("newRecordingBotConnID", "prevRecordingBotConnID", "originalConnID", channelID)
			require.NoError(t, err)

			cs, err = p.getCallState(channelID, true)
			require.NoError(t, err)
			require.Equal(t, "newRecordingBotConnID", cs.Recording.Props.BotConnID)
		})

		t.Run("transcription", func(t *testing.T) {
			cs, err := p.getCallState(channelID, true)
			require.NoError(t, err)
			require.Equal(t, "prevTranscribingBotConnID", cs.Transcription.Props.BotConnID)

			mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

			err = p.handleBotWSReconnect("newTranscribingBotConnID", "prevTranscribingBotConnID", "originalConnID", channelID)
			require.NoError(t, err)

			cs, err = p.getCallState(channelID, true)
			require.NoError(t, err)
			require.Equal(t, "newTranscribingBotConnID", cs.Transcription.Props.BotConnID)
		})
	})
}

func TestWSReader(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
		metrics:           mockMetrics,
	}

	t.Run("user session validation", func(t *testing.T) {
		sessionAuthCheckInterval = time.Second

		t.Run("empty session ID", func(_ *testing.T) {
			us := newUserSession("userID", "channelID", "connID", "callID", false)
			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				p.wsReader(us, "", "handlerID")
			}()

			time.Sleep(1500 * time.Millisecond)
			close(us.wsCloseCh)

			wg.Wait()
		})

		t.Run("valid session", func(_ *testing.T) {
			defer mockAPI.AssertExpectations(t)

			mockAPI.On("GetSession", "authSessionID").Return(&model.Session{
				Id:        "authSessionID",
				ExpiresAt: time.Now().UnixMilli() + 60000,
			}, nil).Once()

			us := newUserSession("userID", "channelID", "connID", "callID", false)
			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				p.wsReader(us, "authSessionID", "handlerID")
			}()

			time.Sleep(1500 * time.Millisecond)
			close(us.wsCloseCh)

			wg.Wait()
		})

		t.Run("valid session, no expiration", func(_ *testing.T) {
			defer mockAPI.AssertExpectations(t)

			mockAPI.On("GetSession", "authSessionID").Return(&model.Session{
				Id: "authSessionID",
			}, nil).Once()

			us := newUserSession("userID", "channelID", "connID", "callID", false)
			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				p.wsReader(us, "authSessionID", "handlerID")
			}()

			time.Sleep(1500 * time.Millisecond)
			close(us.wsCloseCh)

			wg.Wait()
		})

		t.Run("expired session", func(_ *testing.T) {
			defer mockAPI.AssertExpectations(t)

			expiresAt := time.Now().UnixMilli()
			us := newUserSession("userID", "channelID", "connID", "callID", false)

			mockAPI.On("GetSession", "authSessionID").Return(&model.Session{
				Id:        "authSessionID",
				ExpiresAt: expiresAt,
			}, nil).Once()

			mockAPI.On("LogInfo", "invalid or expired session, closing RTC session",
				"origin", mock.AnythingOfType("string"),
				"channelID", us.channelID, "userID", us.userID, "connID", us.connID,
				"sessionID", "authSessionID", "expiresAt", fmt.Sprintf("%d", expiresAt)).Once()

			mockAPI.On("LogDebug", "closeRTCSession",
				"origin", mock.AnythingOfType("string"),
				"userID", us.userID, "connID", us.connID, "channelID", us.channelID).Once()

			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				p.wsReader(us, "authSessionID", "handlerID")
			}()

			time.Sleep(2 * time.Second)
			close(us.wsCloseCh)

			wg.Wait()
		})

		// A transient GetSession error (e.g. DB blip during a pod roll) must not
		// force-disconnect the session; the check is retried on the next tick.
		t.Run("transient session lookup error", func(_ *testing.T) {
			defer mockAPI.AssertExpectations(t)

			us := newUserSession("userID", "channelID", "connID", "callID", false)

			// First tick: transient error — must not disconnect.
			mockAPI.On("GetSession", "authSessionID").Return(nil,
				model.NewAppError("GetSessionById", "We encountered an error finding the session.", nil, "", http.StatusUnauthorized)).Once()

			mockAPI.On("LogWarn", "failed to get session, will retry",
				"origin", mock.AnythingOfType("string"),
				"channelID", us.channelID, "userID", us.userID, "connID", us.connID,
				"err", "GetSessionById: We encountered an error finding the session.").Once()

			// Second tick: succeeds — confirms wsReader retried rather than exiting.
			secondCalled := make(chan struct{})
			mockAPI.On("GetSession", "authSessionID").
				Return(&model.Session{Id: "authSessionID"}, nil).
				Run(func(_ mock.Arguments) { close(secondCalled) }).Once()

			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				p.wsReader(us, "authSessionID", "handlerID")
			}()

			// Wait until the second GetSession call fires, then tear down cleanly.
			<-secondCalled
			close(us.wsCloseCh)

			wg.Wait()
		})

		// MM-64737 bug, which shouldn't happen but somehow did.
		t.Run("nil session but nil error, revoke session, don't crash", func(t *testing.T) {
			defer mockAPI.AssertExpectations(t)

			us := newUserSession("userID", "channelID", "connID", "callID", false)

			mockAPI.On("GetSession", "authSessionID").Return(nil, nil).Once()

			mockAPI.On("LogWarn", "no session found",
				"origin", mock.AnythingOfType("string"),
				"channelID", us.channelID, "userID", us.userID, "connID", us.connID)

			mockAPI.On("LogInfo", "invalid or expired session, closing RTC session",
				"origin", mock.AnythingOfType("string"),
				"channelID", us.channelID, "userID", us.userID, "connID", us.connID).Once()

			mockAPI.On("LogDebug", "closeRTCSession",
				"origin", mock.AnythingOfType("string"),
				"userID", us.userID, "connID", us.connID, "channelID", us.channelID).Once()

			doneCh := make(chan struct{})
			go func() {
				defer close(doneCh)
				p.wsReader(us, "authSessionID", "handlerID")
			}()

			select {
			case <-doneCh:
			case <-time.After(5 * time.Second):
				close(us.wsCloseCh)
				select {
				case <-doneCh:
				case <-time.After(time.Second):
				}
				t.Fatal("wsReader did not return within timeout")
			}
		})
	})
}

func TestHandleCallStateRequest(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	defer mockAPI.AssertExpectations(t)
	defer mockMetrics.AssertExpectations(t)

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
		metrics:           mockMetrics,
	}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)
	p.store = store

	mockAPI.On("LogDebug", mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything)
	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil)
	mockMetrics.On("ObserveClusterMutexGrabTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveClusterMutexLockedTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64"))

	channelID := model.NewId()
	userID := model.NewId()
	connID := model.NewId()

	t.Run("no permissions", func(t *testing.T) {
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()
		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(false).Once()
		err := p.handleCallStateRequest(channelID, userID, connID)
		require.EqualError(t, err, "forbidden")
	})

	t.Run("no call ongoing", func(t *testing.T) {
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()
		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()
		err := p.handleCallStateRequest(channelID, userID, connID)
		require.EqualError(t, err, "no call ongoing")
	})

	t.Run("active call", func(t *testing.T) {
		err := p.store.CreateCall(&public.Call{
			ID:        model.NewId(),
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   model.NewId(),
		})
		require.NoError(t, err)

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionReadChannel).Return(true).Once()
		mockMetrics.On("IncWebSocketEvent", "out", "call_state").Once()
		mockAPI.On("PublishWebSocketEvent", "call_state", mock.Anything, mock.Anything).Once()

		err = p.handleCallStateRequest(channelID, userID, connID)
		require.NoError(t, err)
	})
}

func TestDeferredRTCSessionsCloser(t *testing.T) {
	const rtcdHostIP = "127.0.0.1"

	// Route through rtcd so the disconnects are observable, and so the closer has to carry the
	// host it captured in order to reach the client.
	newPlugin := func(t *testing.T) (*Plugin, *serverMocks.MockRTCDClient) {
		t.Helper()

		mockAPI := &pluginMocks.MockAPI{}
		mockRTCDClient := &serverMocks.MockRTCDClient{}
		t.Cleanup(func() { mockRTCDClient.AssertExpectations(t) })

		p := &Plugin{
			MattermostPlugin: plugin.MattermostPlugin{API: mockAPI},
		}

		store, tearDown := NewTestStore(t)
		t.Cleanup(tearDown)
		p.store = store

		p.rtcdManager = &rtcdClientManager{
			ctx:   p,
			hosts: map[string]*rtcdHost{rtcdHostIP: {ip: rtcdHostIP, client: mockRTCDClient}},
		}

		mockLogs(mockAPI)

		return p, mockRTCDClient
	}

	newCallState := func(t *testing.T, p *Plugin, connIDs ...string) *callState {
		t.Helper()

		call := &public.Call{
			ID:        model.NewId(),
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: model.NewId(),
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   model.NewId(),
			Props:     public.CallProps{RTCDHost: rtcdHostIP},
		}
		require.NoError(t, p.store.CreateCall(call))

		state := &callState{Call: *call, sessions: map[string]*public.CallSession{}}
		for _, connID := range connIDs {
			state.sessions[connID] = &public.CallSession{
				ID:     connID,
				CallID: call.ID,
				UserID: model.NewId(),
			}
		}

		return state
	}

	// Matches the Leave message closeRTCSession sends for a specific session.
	leaveFor := func(connID string) interface{} {
		return mock.MatchedBy(func(msg rtcd.ClientMessage) bool {
			data, ok := msg.Data.(map[string]string)
			return ok && msg.Type == rtcd.ClientMessageLeave && data["sessionID"] == connID
		})
	}

	t.Run("no sessions to close", func(t *testing.T) {
		p, _ := newPlugin(t)
		defer ResetTestStore(t, p.store)

		state := newCallState(t, p)

		// No Send expectations, so the strict mock catches a stray disconnect.
		require.NoError(t, p.deferredRTCSessionsCloser(state, state.Call.ChannelID)())
	})

	t.Run("closes every session in the call", func(t *testing.T) {
		p, mockRTCDClient := newPlugin(t)
		defer ResetTestStore(t, p.store)

		firstConnID, secondConnID := model.NewId(), model.NewId()
		state := newCallState(t, p, firstConnID, secondConnID)

		mockRTCDClient.On("Send", leaveFor(firstConnID)).Return(nil).Once()
		mockRTCDClient.On("Send", leaveFor(secondConnID)).Return(nil).Once()

		require.NoError(t, p.deferredRTCSessionsCloser(state, state.Call.ChannelID)())
	})

	t.Run("still routes to the right host once the ended call has been persisted", func(t *testing.T) {
		p, mockRTCDClient := newPlugin(t)
		defer ResetTestStore(t, p.store)

		connID := model.NewId()
		state := newCallState(t, p, connID)

		// This is the regression the capture-then-close split guards: setCallEnded blanks
		// Props.RTCDHost, so a closer that resolved the host at call time would have nothing left
		// to route through by the time it runs.
		closeSessions := p.deferredRTCSessionsCloser(state, state.Call.ChannelID)

		setCallEnded(&state.Call)
		require.NoError(t, p.store.UpdateCall(&state.Call))

		mockRTCDClient.On("Send", leaveFor(connID)).Return(nil).Once()

		require.NoError(t, closeSessions())
	})

	t.Run("closes the sessions captured, not the ones left in the state", func(t *testing.T) {
		p, mockRTCDClient := newPlugin(t)
		defer ResetTestStore(t, p.store)

		connID := model.NewId()
		state := newCallState(t, p, connID)

		closeSessions := p.deferredRTCSessionsCloser(state, state.Call.ChannelID)

		// Sessions are deleted before the closer runs, so it has to work off its own snapshot.
		state.sessions = map[string]*public.CallSession{}

		mockRTCDClient.On("Send", leaveFor(connID)).Return(nil).Once()

		require.NoError(t, closeSessions())
	})

	t.Run("joins the failures and keeps closing the remaining sessions", func(t *testing.T) {
		p, mockRTCDClient := newPlugin(t)
		defer ResetTestStore(t, p.store)

		failingConnID, healthyConnID := model.NewId(), model.NewId()
		state := newCallState(t, p, failingConnID, healthyConnID)

		mockRTCDClient.On("Send", leaveFor(failingConnID)).Return(fmt.Errorf("rtcd unreachable")).Once()
		mockRTCDClient.On("Send", leaveFor(healthyConnID)).Return(nil).Once()

		err := p.deferredRTCSessionsCloser(state, state.Call.ChannelID)()

		// One failure must not stop the other session from being disconnected, and the error
		// has to name the session that failed so a partial failure stays diagnosable.
		require.Error(t, err)
		require.ErrorContains(t, err, failingConnID)
		require.ErrorContains(t, err, state.sessions[failingConnID].UserID)
		require.ErrorContains(t, err, "rtcd unreachable")
		require.NotContains(t, err.Error(), healthyConnID)
	})

	t.Run("names every session when they all fail", func(t *testing.T) {
		p, mockRTCDClient := newPlugin(t)
		defer ResetTestStore(t, p.store)

		firstConnID, secondConnID := model.NewId(), model.NewId()
		state := newCallState(t, p, firstConnID, secondConnID)

		mockRTCDClient.On("Send", leaveFor(firstConnID)).Return(fmt.Errorf("rtcd unreachable")).Once()
		mockRTCDClient.On("Send", leaveFor(secondConnID)).Return(fmt.Errorf("rtcd unreachable")).Once()

		err := p.deferredRTCSessionsCloser(state, state.Call.ChannelID)()

		require.Error(t, err)
		require.ErrorContains(t, err, firstConnID)
		require.ErrorContains(t, err, secondConnID)
	})
}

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
		p.botSession = &model.Session{
			UserId: botUserID,
		}
		defer func() { p.botSession = nil }()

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

			mockMetrics.On("IncWebSocketEvent", "out", wsEventUserMuted).Twice()

			mockAPI.On("PublishWebSocketEvent", wsEventUserMuted, map[string]any{
				"channelID": callChannelID,
			}, &model.WebsocketBroadcast{
				UserId: botUserID,
			}).Once()

			mockAPI.On("PublishWebSocketEvent", wsEventUserMuted, map[string]any{
				"channelID": callChannelID,
			}, &model.WebsocketBroadcast{
				ChannelId: callChannelID,
				OmitUsers: map[string]bool{botUserID: true},
			}).Once()

			p.publishWebSocketEvent(wsEventUserMuted, data, bc)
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

		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserMuted).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserMuted, map[string]any{
			"session_id": "userSessionID",
		}, &model.WebsocketBroadcast{
			ConnectionId: "userConnID",
		}).Once()

		p.publishWebSocketEvent(wsEventUserMuted, data, bc)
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
		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserMuted).Once()

		mockAPI.On("PublishWebSocketEvent", wsEventUserMuted, data, &model.WebsocketBroadcast{
			ChannelId: callChannelID,
			UserId:    "userA",
		}).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserMuted, data, &model.WebsocketBroadcast{
			ChannelId: callChannelID,
			UserId:    "userC",
		}).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserMuted, data, &model.WebsocketBroadcast{
			ChannelId: callChannelID,
			UserId:    "userD",
		}).Once()

		p.publishWebSocketEvent(wsEventUserMuted, data, bc)
	})
}

func TestWebSocketMessageHasBeenPostedUTF8Validation(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}

	defer mockAPI.AssertExpectations(t)

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
	}

	t.Run("invalid UTF-8 in action", func(_ *testing.T) {
		// Create action with invalid UTF-8 bytes (0xFF, 0xFE)
		malformedAction := wsActionPrefix + "join" + string([]byte{0xFF, 0xFE})

		req := &model.WebSocketRequest{
			Action: malformedAction,
			Data: map[string]interface{}{
				"channelID": model.NewId(),
			},
		}

		mockAPI.On("LogError", "invalid UTF-8 in action", "origin", mock.AnythingOfType("string")).Once()

		p.WebSocketMessageHasBeenPosted(model.NewId(), model.NewId(), req)
	})

	t.Run("missing action prefix - returns early", func(t *testing.T) {
		// Action without the correct prefix should be ignored
		req := &model.WebSocketRequest{
			Action: "some_other_plugin_action",
			Data: map[string]interface{}{
				"channelID": model.NewId(),
			},
		}

		// Explicitly assert no API methods are called - proves early return
		p.WebSocketMessageHasBeenPosted(model.NewId(), model.NewId(), req)

		mockAPI.AssertNotCalled(t, "LogError")
		mockAPI.AssertNotCalled(t, "LogDebug")
		mockAPI.AssertNotCalled(t, "LogInfo")
	})

	t.Run("invalid message type", func(_ *testing.T) {
		// Action with correct prefix but unknown message type
		req := &model.WebSocketRequest{
			Action: wsActionPrefix + "invalid_unknown_action",
			Data:   map[string]interface{}{},
		}

		mockAPI.On("LogError", "invalid message type", "origin", mock.AnythingOfType("string"), "type", "invalid_unknown_action").Once()

		p.WebSocketMessageHasBeenPosted(model.NewId(), model.NewId(), req)
	})

	t.Run("valid message type - ping", func(t *testing.T) {
		// Ping is a valid message type that should be handled
		req := &model.WebSocketRequest{
			Action: wsActionPrefix + "ping",
			Data:   map[string]interface{}{},
		}

		// Ping should return early after validation, no other API calls
		p.WebSocketMessageHasBeenPosted(model.NewId(), model.NewId(), req)

		mockAPI.AssertNotCalled(t, "LogError")
	})

	t.Run("valid message types recognized", func(t *testing.T) {
		// Test that isValidClientMessageType recognizes all defined message types
		validTypes := []string{
			"join", "leave", "reconnect", "sdp", "ice",
			"mute", "unmute", "voice_on", "voice_off",
			"screen_on", "screen_off", "raise_hand", "unraise_hand",
			"react", "caption", "metric", "call_state", "ping",
		}

		for _, msgType := range validTypes {
			if !isValidClientMessageType(msgType) {
				t.Errorf("Valid message type %q not recognized by isValidClientMessageType", msgType)
			}
		}

		// Test that invalid types are rejected
		invalidTypes := []string{
			"invalid", "unknown", "hack", "exploit", "",
		}

		for _, msgType := range invalidTypes {
			if isValidClientMessageType(msgType) {
				t.Errorf("Invalid message type %q was incorrectly accepted by isValidClientMessageType", msgType)
			}
		}
	})
}

func TestHandleJoin(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}
	mockRTCMetrics := &rtcMocks.MockMetrics{}

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
		metrics:           mockMetrics,
		configuration: &configuration{
			ClientConfig: ClientConfig{
				DefaultEnabled: model.NewPointer(true),
			},
		},
		sessions:               map[string]*session{},
		addSessionsBatchers:    map[string]*batching.Batcher{},
		removeSessionsBatchers: map[string]*batching.Batcher{},
		dmNoAnswerTimers:       map[string]*time.Timer{},
	}

	p.licenseChecker = enterprise.NewLicenseChecker(p.API)

	mockMetrics.On("RTCMetrics").Return(mockRTCMetrics).Once()
	mockAPI.On("LogDebug", mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything)

	mockAPI.On("LogDebug", "session has joined call",
		"origin", mock.AnythingOfType("string"),
		"userID", mock.AnythingOfType("string"),
		"sessionID", mock.AnythingOfType("string"),
		"channelID", mock.AnythingOfType("string"),
		"callID", mock.AnythingOfType("string"),
		"remoteAddr", mock.AnythingOfType("string"),
		"xForwardedFor", mock.AnythingOfType("string"),
	)

	mockAPI.On("LogInfo", mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything)

	rtcServer, err := rtc.NewServer(rtc.ServerConfig{
		ICEPortUDP:      33443,
		ICEPortTCP:      33443,
		UDPSocketsCount: runtime.NumCPU(),
	}, newLogger(&p), p.metrics.RTCMetrics())
	require.NoError(t, err)

	err = rtcServer.Start()
	require.NoError(t, err)

	p.rtcServer = rtcServer
	defer func() {
		err := p.rtcServer.Stop()
		require.NoError(t, err)
	}()

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)
	p.store = store

	mockMetrics.On("ObserveClusterMutexGrabTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveClusterMutexLockedTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64"))

	t.Run("connection already in a call", func(t *testing.T) {
		defer ResetTestStore(t, p.store)

		channelID := model.NewId()
		connID := model.NewId()

		p.mut.Lock()
		p.sessions[connID] = newUserSession("userID", model.NewId(), connID, model.NewId(), false)
		p.mut.Unlock()
		defer func() {
			p.mut.Lock()
			delete(p.sessions, connID)
			p.mut.Unlock()
		}()

		err := p.handleJoin("userID", connID, "", callsJoinData{
			CallsClientJoinData: CallsClientJoinData{ChannelID: channelID},
		})
		require.EqualError(t, err, "session is already connected")

		call, err := p.store.GetActiveCallByChannelID(channelID, db.GetCallOpts{})
		require.ErrorIs(t, err, db.ErrNotFound)
		require.Nil(t, call)
	})

	t.Run("no batching", func(t *testing.T) {
		defer mockAPI.AssertExpectations(t)
		defer mockMetrics.AssertExpectations(t)
		defer mockRTCMetrics.AssertExpectations(t)

		channelID := model.NewId()
		userID := model.NewId()
		connID := model.NewId()
		authSessionID := ""
		postID := model.NewId()

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()
		mockAPI.On("GetChannel", channelID).Return(&model.Channel{
			Id:   channelID,
			Type: model.ChannelTypeOpen,
		}, nil).Once()

		mockAPI.On("GetChannelStats", channelID).Return(&model.ChannelStats{
			MemberCount: 10,
		}, nil).Once()

		// Call lock
		mockAPI.On("KVSetWithOptions", "mutex_call_"+channelID, []byte{0x1}, mock.Anything).Return(true, nil)

		// We'd be starting a new call
		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallHostChanged).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallHostChanged, mock.Anything,
			&model.WebsocketBroadcast{UserId: userID, ChannelId: channelID, ReliableClusterSend: true}).Once()
		// Call started post creation
		mockAPI.On("GetUser", userID).Return(&model.User{Id: userID}, nil).Once()
		mockAPI.On("GetConfig").Return(&model.Config{}, nil).Times(4)
		mockAPI.On("CreatePost", mock.AnythingOfType("*model.Post")).Return(&model.Post{Id: postID}, nil).Once()
		createPost(t, store, postID, userID, channelID)

		mockAPI.On("GetLicense").Return(&model.License{
			SkuShortName: "enterprise",
		}, nil)
		defer mockAPI.On("GetLicense").Return(&model.License{
			SkuShortName: "enterprise",
		}, nil).Unset()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallStart).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallStart, mock.Anything,
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()

		mockRTCMetrics.On("IncRTCSessions", "default").Once()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventJoin).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventJoin, map[string]any{"connID": connID},
			&model.WebsocketBroadcast{ConnectionId: connID, ReliableClusterSend: true}).Once()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserJoined).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserJoined, map[string]any{"session_id": connID, "user_id": userID},
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallState).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallState, mock.Anything,
			&model.WebsocketBroadcast{UserId: userID, ReliableClusterSend: true}).Once()

		mockMetrics.On("IncWebSocketConn").Once()

		// Call unlock
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		err := p.handleJoin(userID, connID, authSessionID, callsJoinData{
			CallsClientJoinData: CallsClientJoinData{
				ChannelID: channelID,
			},
		})
		require.NoError(t, err)

		// Verify user session was successfully added.
		require.NotNil(t, p.sessions[connID])

		// Verify call was started
		state, err := p.getCallState(channelID, true)
		require.NoError(t, err)
		require.NotNil(t, state)

		// Verify session was added to call.
		require.Len(t, state.sessions, 1)
		require.Equal(t, connID, state.sessions[connID].ID)

		// Verify no batching was needed
		require.Empty(t, p.addSessionsBatchers)

		// Session leaving call path

		// Trigger leave call
		p.mut.RLock()
		close(p.sessions[connID].leaveCh)
		p.mut.RUnlock()

		mockMetrics.On("DecWebSocketConn").Once()
		mockRTCMetrics.On("DecRTCSessions", "default").Once()
		mockRTCMetrics.On("IncRTCConnState", "closed").Once()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserLeft).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserLeft, map[string]any{"session_id": connID, "user_id": userID},
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()

		// Only this one user ever joined, so removeUserSession checks the channel type to tell a
		// cancelled DM call apart from one that ended normally.
		mockAPI.On("GetChannel", channelID).Return(&model.Channel{
			Id:   channelID,
			Type: model.ChannelTypeOpen,
		}, nil).Once()

		mockAPI.On("UpdatePost", mock.AnythingOfType("*model.Post")).Return(&model.Post{Id: postID}, nil).Once()

		// Call unlock
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		// Verify no batching was needed
		p.mut.RLock()
		require.Empty(t, p.removeSessionsBatchers)
		p.mut.RUnlock()

		// We need to give it some time as leaving happens in a goroutine.
		time.Sleep(5 * time.Second)

		// Verify user session was removed.
		p.mut.RLock()
		require.Empty(t, p.sessions)
		p.mut.RUnlock()

		// Verify call ended
		state, err = p.getCallState(channelID, true)
		require.NoError(t, err)
		require.Nil(t, state)
	})

	t.Run("batching", func(t *testing.T) {
		defer mockAPI.AssertExpectations(t)
		defer mockMetrics.AssertExpectations(t)
		defer mockRTCMetrics.AssertExpectations(t)

		channelID := model.NewId()
		postID := model.NewId()

		// Call lock
		mockAPI.On("KVSetWithOptions", "mutex_call_"+channelID, []byte{0x1}, mock.Anything).Return(true, nil)
		// Call unlock
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		defer mockAPI.On("GetLicense").Return(&model.License{
			SkuShortName: "enterprise",
		}, nil).Unset()

		// Who gets to be host is non deterministic as it depends on the order in which sessions leave
		// so can only make a generic assertion.
		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallHostChanged)
		defer mockMetrics.On("IncWebSocketEvent", "out", wsEventCallHostChanged).Unset()
		mockAPI.On("PublishWebSocketEvent", wsEventCallHostChanged, mock.Anything, mock.Anything)
		defer mockAPI.On("PublishWebSocketEvent", wsEventCallHostChanged, mock.Anything, mock.Anything).Unset()

		for i := 0; i < 10; i++ {
			userID := model.NewId()
			connID := model.NewId()
			authSessionID := ""

			mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()
			mockAPI.On("GetChannel", channelID).Return(&model.Channel{
				Id:   channelID,
				Type: model.ChannelTypeOpen,
			}, nil).Once()

			mockAPI.On("GetChannelStats", channelID).Return(&model.ChannelStats{
				MemberCount: int64(minMembersCountForBatching),
			}, nil).Once()

			if i == 0 {
				// Call started post creation
				mockAPI.On("GetUser", userID).Return(&model.User{Id: userID}, nil).Once()
				mockAPI.On("GetConfig").Return(&model.Config{}, nil).Times(4)
				mockAPI.On("CreatePost", mock.AnythingOfType("*model.Post")).Return(&model.Post{Id: postID}, nil).Once()
				createPost(t, store, postID, userID, channelID)

				mockMetrics.On("IncWebSocketEvent", "out", wsEventCallStart).Once()
				mockAPI.On("PublishWebSocketEvent", wsEventCallStart, mock.Anything,
					&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()
			}

			mockAPI.On("GetLicense").Return(&model.License{
				SkuShortName: "enterprise",
			}, nil)

			mockRTCMetrics.On("IncRTCSessions", "default").Once()

			mockMetrics.On("IncWebSocketEvent", "out", wsEventJoin).Once()
			mockAPI.On("PublishWebSocketEvent", wsEventJoin, map[string]any{"connID": connID},
				&model.WebsocketBroadcast{ConnectionId: connID, ReliableClusterSend: true}).Once()

			mockMetrics.On("IncWebSocketEvent", "out", wsEventUserJoined).Once()
			mockAPI.On("PublishWebSocketEvent", wsEventUserJoined, map[string]any{"session_id": connID, "user_id": userID},
				&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()

			mockMetrics.On("IncWebSocketEvent", "out", wsEventCallState).Once()
			mockAPI.On("PublishWebSocketEvent", wsEventCallState, mock.Anything,
				&model.WebsocketBroadcast{UserId: userID, ReliableClusterSend: true}).Once()

			mockMetrics.On("IncWebSocketConn").Once()

			err := p.handleJoin(userID, connID, authSessionID, callsJoinData{
				CallsClientJoinData: CallsClientJoinData{
					ChannelID: channelID,
				},
			})
			require.NoError(t, err)
		}

		// Verify batching was used
		p.mut.RLock()
		require.NotNil(t, p.addSessionsBatchers[channelID])
		p.mut.RUnlock()

		// Give enough time for the batch to run
		time.Sleep(5 * time.Second)

		// Verify user sessions were successfully added
		p.mut.RLock()
		require.Len(t, p.sessions, 10)
		p.mut.RUnlock()

		// Verify call was started
		state, err := p.getCallState(channelID, true)
		require.NoError(t, err)
		require.NotNil(t, state)

		// Verify session was added to call
		require.Len(t, state.sessions, 10)

		// Session leaving call path

		// removeUserSession calls GetChannel for DM auto-end check when sessions remain.
		// Channel is open (not DM), so auto-end won't fire, but the call must be handled.
		mockAPI.On("GetChannel", channelID).Return(&model.Channel{
			Id:   channelID,
			Type: model.ChannelTypeOpen,
		}, nil)

		mockMetrics.On("DecWebSocketConn").Times(10)
		mockRTCMetrics.On("DecRTCSessions", "default").Times(10)
		mockRTCMetrics.On("IncRTCConnState", "closed").Times(10)

		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserLeft).Times(10)
		mockAPI.On("PublishWebSocketEvent", wsEventUserLeft, mock.Anything,
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Times(10)

		mockAPI.On("UpdatePost", mock.AnythingOfType("*model.Post")).Return(&model.Post{Id: postID}, nil).Once()

		// Call unlock
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		minMembersCountForBatching = 10

		p.mut.RLock()
		for _, us := range p.sessions {
			close(us.leaveCh)
		}
		p.mut.RUnlock()

		// We need to give it some time as leaving happens in a goroutine
		time.Sleep(time.Second)

		// Verify batching was used
		p.mut.RLock()
		require.NotNil(t, p.removeSessionsBatchers[channelID])
		p.mut.RUnlock()

		// Give enough time for the batch to run
		time.Sleep(5 * time.Second)

		// Verify user sessions were removed
		p.mut.RLock()
		require.Empty(t, p.sessions)
		p.mut.RUnlock()

		// Verify call ended
		state, err = p.getCallState(channelID, true)
		require.NoError(t, err)
		require.Nil(t, state)

		p.mut.RLock()
		require.Empty(t, p.removeSessionsBatchers)
		require.Empty(t, p.addSessionsBatchers)
		p.mut.RUnlock()
	})

	t.Run("batching - concurrent join and leave", func(t *testing.T) {
		defer mockAPI.AssertExpectations(t)
		defer mockMetrics.AssertExpectations(t)
		defer mockRTCMetrics.AssertExpectations(t)

		channelID := model.NewId()
		postID := model.NewId()
		userID := model.NewId()

		// Call lock
		mockAPI.On("KVSetWithOptions", "mutex_call_"+channelID, []byte{0x1}, mock.Anything).Return(true, nil)
		// Call unlock
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		defer mockAPI.On("GetLicense").Return(&model.License{
			SkuShortName: "enterprise",
		}, nil).Unset()

		// Who gets to be host is non deterministic as it depends on the order in which sessions leave
		// so can only make a generic assertion.
		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallHostChanged)
		defer mockMetrics.On("IncWebSocketEvent", "out", wsEventCallHostChanged).Unset()
		mockAPI.On("PublishWebSocketEvent", wsEventCallHostChanged, mock.Anything, mock.Anything)
		defer mockAPI.On("PublishWebSocketEvent", wsEventCallHostChanged, mock.Anything, mock.Anything).Unset()

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true)
		mockAPI.On("GetChannel", channelID).Return(&model.Channel{
			Id:   channelID,
			Type: model.ChannelTypeOpen,
		}, nil)
		mockAPI.On("GetChannelStats", channelID).Return(&model.ChannelStats{
			MemberCount: int64(minMembersCountForBatching),
		}, nil)
		mockAPI.On("GetUser", userID).Return(&model.User{Id: userID}, nil)
		mockAPI.On("GetConfig").Return(&model.Config{}, nil)
		defer mockAPI.On("GetConfig").Return(&model.Config{}, nil).Unset()
		mockAPI.On("CreatePost", mock.Anything).Return(&model.Post{Id: postID}, nil)
		defer mockAPI.On("CreatePost", mock.Anything).Return(&model.Post{Id: postID}, nil).Unset()
		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallStart)
		defer mockMetrics.On("IncWebSocketEvent", "out", wsEventCallStart).Unset()
		mockAPI.On("PublishWebSocketEvent", wsEventCallStart, mock.Anything,
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true})
		mockAPI.On("GetLicense").Return(&model.License{
			SkuShortName: "enterprise",
		}, nil)
		mockRTCMetrics.On("IncRTCSessions", "default")
		defer mockRTCMetrics.On("IncRTCSessions", "default").Unset()
		mockMetrics.On("IncWebSocketEvent", "out", wsEventJoin)
		defer mockMetrics.On("IncWebSocketEvent", "out", wsEventJoin).Unset()
		mockAPI.On("PublishWebSocketEvent", wsEventJoin, mock.Anything, mock.Anything)
		defer mockAPI.On("PublishWebSocketEvent", wsEventJoin, mock.Anything, mock.Anything).Unset()
		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserJoined)
		defer mockMetrics.On("IncWebSocketEvent", "out", wsEventUserJoined).Unset()
		mockAPI.On("PublishWebSocketEvent", wsEventUserJoined, mock.Anything, mock.Anything)
		defer mockAPI.On("PublishWebSocketEvent", wsEventUserJoined, mock.Anything, mock.Anything).Unset()
		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallState)
		defer mockMetrics.On("IncWebSocketEvent", "out", wsEventCallState).Unset()
		mockAPI.On("PublishWebSocketEvent", wsEventCallState, mock.Anything,
			&model.WebsocketBroadcast{UserId: userID, ReliableClusterSend: true})
		defer mockAPI.On("PublishWebSocketEvent", wsEventCallState, mock.Anything,
			&model.WebsocketBroadcast{UserId: userID, ReliableClusterSend: true}).Unset()
		mockMetrics.On("IncWebSocketConn")
		defer mockMetrics.On("IncWebSocketConn").Unset()

		// Session leaving call path
		mockMetrics.On("DecWebSocketConn")
		defer mockMetrics.On("DecWebSocketConn").Unset()
		mockRTCMetrics.On("DecRTCSessions", "default")
		defer mockRTCMetrics.On("DecRTCSessions", "default").Unset()
		mockRTCMetrics.On("IncRTCConnState", "closed")
		defer mockRTCMetrics.On("IncRTCConnState", "closed").Unset()
		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserLeft)
		defer mockMetrics.On("IncWebSocketEvent", "out", wsEventUserLeft).Unset()
		mockAPI.On("PublishWebSocketEvent", wsEventUserLeft, mock.Anything,
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true})
		defer mockAPI.On("PublishWebSocketEvent", wsEventUserLeft, mock.Anything,
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Unset()
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil)
		mockAPI.On("LogError", mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything)

		defer func(minVal int) {
			minMembersCountForBatching = minVal
			newBatcher = batching.NewBatcher
		}(minMembersCountForBatching)
		minMembersCountForBatching = 1

		var processedItems int

		newBatcher = func(_ batching.Config) (*batching.Batcher, error) {
			return batching.NewBatcher(batching.Config{
				Interval: 50 * time.Millisecond,
				Size:     10,
				PreRunCb: func(ctx batching.Context) error {
					state, err := p.lockCallReturnState(channelID)
					require.NoError(t, err)
					ctx["callState"] = state
					return nil
				},
				PostRunCb: func(ctx batching.Context) error {
					p.mut.Lock()
					processedItems += ctx[batching.ContextBatchSizeKey].(int)
					p.mut.Unlock()
					p.unlockCall(channelID)
					return nil
				},
			})
		}

		// Initialize batchers
		joinBatcher, err := batching.NewBatcher(batching.Config{
			Interval: 50 * time.Millisecond,
			Size:     10,
			PreRunCb: func(ctx batching.Context) error {
				state, err := p.lockCallReturnState(channelID)
				require.NoError(t, err)
				ctx["callState"] = state
				return nil
			},
			PostRunCb: func(ctx batching.Context) error {
				state := ctx["callState"].(*callState)
				p.mut.Lock()
				for sessionID := range state.sessions {
					select {
					case <-p.sessions[sessionID].leaveCh:
					default:
						close(p.sessions[sessionID].leaveCh)
					}
				}
				processedItems += ctx[batching.ContextBatchSizeKey].(int)
				p.mut.Unlock()
				p.unlockCall(channelID)
				return nil
			},
		})
		require.NoError(t, err)
		p.mut.Lock()
		p.addSessionsBatchers[channelID] = joinBatcher
		p.mut.Unlock()
		joinBatcher.Start()

		leaveBatcher, err := batching.NewBatcher(batching.Config{
			Interval: 50 * time.Millisecond,
			Size:     10,
			PreRunCb: func(ctx batching.Context) error {
				state, err := p.lockCallReturnState(channelID)
				require.NoError(t, err)
				ctx["callState"] = state

				return nil
			},
			PostRunCb: func(ctx batching.Context) error {
				p.mut.Lock()
				processedItems += ctx[batching.ContextBatchSizeKey].(int)
				p.mut.Unlock()

				p.unlockCall(channelID)
				return nil
			},
		})
		require.NoError(t, err)
		p.mut.Lock()
		p.removeSessionsBatchers[channelID] = leaveBatcher
		p.mut.Unlock()
		leaveBatcher.Start()

		for i := 0; i < 10; i++ {
			connID := model.NewId()
			authSessionID := ""

			go func(i int) {
				time.Sleep(time.Duration(10*i) * time.Millisecond)
				err := p.handleJoin(userID, connID, authSessionID, callsJoinData{
					CallsClientJoinData: CallsClientJoinData{
						ChannelID: channelID,
					},
				})
				require.NoError(t, err)
			}(i)
		}

		// Give enough time for the batches to run
		time.Sleep(5 * time.Second)

		// Verify user sessions were removed
		p.mut.RLock()
		require.Empty(t, p.sessions)
		p.mut.RUnlock()

		// Verify batches were cleaned up
		p.mut.RLock()
		require.Empty(t, p.addSessionsBatchers)
		require.Empty(t, p.removeSessionsBatchers)
		p.mut.RUnlock()

		// Verify all the expected batch items were executed
		require.Equal(t, 10*2, processedItems)
	})

	t.Run("admin warning", func(t *testing.T) {
		defer mockAPI.AssertExpectations(t)
		defer mockMetrics.AssertExpectations(t)
		defer mockRTCMetrics.AssertExpectations(t)

		channelID := model.NewId()
		userID := model.NewId()
		connID := model.NewId()
		postID := model.NewId()
		authSessionID := ""

		os.Setenv("MM_CALLS_CONCURRENT_SESSIONS_THRESHOLD", "1")
		defer os.Unsetenv("MM_CALLS_CONCURRENT_SESSIONS_THRESHOLD")

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()
		mockAPI.On("GetChannel", channelID).Return(&model.Channel{
			Id:   channelID,
			Type: model.ChannelTypeDirect,
		}, nil).Once()

		mockAPI.On("GetChannelStats", channelID).Return(&model.ChannelStats{
			MemberCount: 1,
		}, nil).Once()

		// Call lock
		mockAPI.On("KVSetWithOptions", "mutex_call_"+channelID, []byte{0x1}, mock.Anything).Return(true, nil)

		// We'd be starting a new call
		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallHostChanged).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallHostChanged, mock.Anything,
			&model.WebsocketBroadcast{UserId: userID, ChannelId: channelID, ReliableClusterSend: true}).Once()

		// Call started post creation
		mockAPI.On("GetUser", userID).Return(&model.User{Id: userID}, nil).Once()
		mockAPI.On("GetConfig").Return(&model.Config{}, nil).Times(3)
		mockAPI.On("CreatePost", mock.AnythingOfType("*model.Post")).Return(&model.Post{Id: postID}, nil).Once()
		createPost(t, store, postID, userID, channelID)

		mockAPI.On("GetLicense").Return(&model.License{}, nil)

		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallStart).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallStart, mock.Anything,
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()

		mockAPI.On("KVSetWithOptions", "concurrent_sessions_warning", mock.Anything, mock.Anything).Return(true, nil).Once()

		mockAPI.On("GetUsers", mock.AnythingOfType("*model.UserGetOptions")).Return([]*model.User{
			{
				Id:     "adminID",
				Locale: "it",
			},
		}, nil).Once()

		mockAPI.On("GetDirectChannel", "adminID", "").Return(&model.Channel{
			Id: "channelID",
		}, nil).Once()

		mockAPI.On("IsEnterpriseReady").Return(false).Once()

		mockAPI.On("CreatePost", &model.Post{
			UserId:    "",
			ChannelId: "channelID",
			Message:   ":warning: app.admin.concurrent_sessions_warning.intro\r\n\r\napp.admin.concurrent_sessions_warning.team",
		}).Return(&model.Post{Id: "postID"}, nil).Once()

		mockRTCMetrics.On("IncRTCSessions", "default").Once()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventJoin).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventJoin, map[string]any{"connID": connID},
			&model.WebsocketBroadcast{ConnectionId: connID, ReliableClusterSend: true}).Once()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserJoined).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserJoined, map[string]any{"session_id": connID, "user_id": userID},
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventCallState).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallState, mock.Anything,
			&model.WebsocketBroadcast{UserId: userID, ReliableClusterSend: true}).Once()

		mockMetrics.On("IncWebSocketConn").Once()

		// Call unlock
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		mockAPI.On("UpdatePost", mock.AnythingOfType("*model.Post")).Return(&model.Post{Id: postID}, nil).Once()

		mockAPI.On("LogWarn", "The number of active call sessions is high. Consider deploying a dedicated RTCD service.", mock.Anything, mock.Anything)

		err := p.handleJoin(userID, connID, authSessionID, callsJoinData{
			CallsClientJoinData: CallsClientJoinData{
				ChannelID: channelID,
			},
		})
		require.NoError(t, err)

		mockMetrics.On("DecWebSocketConn").Once()
		mockRTCMetrics.On("DecRTCSessions", "default").Once()
		mockRTCMetrics.On("IncRTCConnState", "closed").Once()

		mockMetrics.On("IncWebSocketEvent", "out", wsEventUserLeft).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventUserLeft, map[string]any{"session_id": connID, "user_id": userID},
			&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()

		// This is a DM where only the caller ever joined, so removeUserSession looks the channel up
		// to decide the call was cancelled rather than ended.
		mockAPI.On("GetChannel", channelID).Return(&model.Channel{
			Id:   channelID,
			Type: model.ChannelTypeDirect,
		}, nil).Once()

		// Call unlock
		mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

		// Trigger leave call
		p.mut.RLock()
		close(p.sessions[connID].leaveCh)
		p.mut.RUnlock()

		// We need to give it some time as leaving happens in a goroutine.
		time.Sleep(2 * time.Second)
	})

	t.Run("expected post", func(t *testing.T) {
		setupCall := func(t *testing.T, channelID, postID string) (callerConnID string) {
			t.Helper()
			callID := model.NewId()
			callerConnID = model.NewId()
			callerID := model.NewId()
			require.NoError(t, p.store.CreateCall(&public.Call{
				ID:        callID,
				CreateAt:  time.Now().UnixMilli(),
				ChannelID: channelID,
				StartAt:   time.Now().UnixMilli(),
				PostID:    postID,
				OwnerID:   callerID,
				Props: public.CallProps{
					Hosts: []string{callerID},
				},
			}))
			require.NoError(t, p.store.CreateCallSession(&public.CallSession{
				ID:     callerConnID,
				CallID: callID,
				UserID: callerID,
				JoinAt: time.Now().UnixMilli(),
			}))
			return callerConnID
		}

		mockJoinPreChecks := func(userID, channelID string, channelType model.ChannelType) {
			mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()
			mockAPI.On("GetChannel", channelID).Return(&model.Channel{
				Id:   channelID,
				Type: channelType,
			}, nil).Once()
			mockAPI.On("GetChannelStats", channelID).Return(&model.ChannelStats{
				MemberCount: 2,
			}, nil).Once()

			// Call lock
			mockAPI.On("KVSetWithOptions", "mutex_call_"+channelID, []byte{0x1}, mock.Anything).Return(true, nil)
			// Call unlock
			mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()
		}

		for _, tc := range []struct {
			name         string
			ongoingPost  bool
			expectedPost string
		}{
			{name: "rejected when no call is ongoing", expectedPost: model.NewId()},
			{name: "rejected when the ongoing call has a different post", ongoingPost: true, expectedPost: model.NewId()},
		} {
			t.Run(tc.name, func(t *testing.T) {
				defer mockAPI.AssertExpectations(t)
				defer mockMetrics.AssertExpectations(t)
				defer ResetTestStore(t, p.store)

				channelID := model.NewId()
				userID := model.NewId()
				connID := model.NewId()

				var sessionsBefore int
				if tc.ongoingPost {
					setupCall(t, channelID, model.NewId())
					sessionsBefore = 1
				}

				mockJoinPreChecks(userID, channelID, model.ChannelTypeDirect)

				mockMetrics.On("IncWebSocketEvent", "out", wsEventError).Once()
				mockAPI.On("PublishWebSocketEvent", wsEventError, map[string]any{"data": "call is no longer ongoing", "connID": connID},
					&model.WebsocketBroadcast{ConnectionId: connID, ReliableClusterSend: true}).Once()

				err := p.handleJoin(userID, connID, "", callsJoinData{
					CallsClientJoinData: CallsClientJoinData{
						ChannelID:      channelID,
						ExpectedPostID: tc.expectedPost,
					},
				})
				require.NoError(t, err)

				p.mut.RLock()
				require.Nil(t, p.sessions[connID])
				p.mut.RUnlock()

				state, err := p.getCallState(channelID, true)
				require.NoError(t, err)
				if !tc.ongoingPost {
					require.Nil(t, state)
					return
				}
				require.NotNil(t, state)
				require.Len(t, state.sessions, sessionsBefore)
				require.NotContains(t, state.sessions, connID)
			})
		}

		t.Run("joins the ongoing call with the matching post", func(t *testing.T) {
			defer mockAPI.AssertExpectations(t)
			defer mockMetrics.AssertExpectations(t)
			defer mockRTCMetrics.AssertExpectations(t)
			defer ResetTestStore(t, p.store)

			channelID := model.NewId()
			userID := model.NewId()
			connID := model.NewId()
			postID := model.NewId()
			setupCall(t, channelID, postID)

			// Not a DM, so leaving doesn't auto-end the seeded call.
			mockJoinPreChecks(userID, channelID, model.ChannelTypeOpen)

			mockAPI.On("GetLicense").Return(&model.License{}, nil)
			defer mockAPI.On("GetLicense").Return(&model.License{}, nil).Unset()

			mockRTCMetrics.On("IncRTCSessions", "default").Once()

			mockMetrics.On("IncWebSocketEvent", "out", wsEventJoin).Once()
			mockAPI.On("PublishWebSocketEvent", wsEventJoin, map[string]any{"connID": connID},
				&model.WebsocketBroadcast{ConnectionId: connID, ReliableClusterSend: true}).Once()

			mockMetrics.On("IncWebSocketEvent", "out", wsEventUserJoined).Once()
			mockAPI.On("PublishWebSocketEvent", wsEventUserJoined, map[string]any{"session_id": connID, "user_id": userID},
				&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()

			mockMetrics.On("IncWebSocketEvent", "out", wsEventCallState).Once()
			mockAPI.On("PublishWebSocketEvent", wsEventCallState, mock.Anything,
				&model.WebsocketBroadcast{UserId: userID, ReliableClusterSend: true}).Once()

			mockMetrics.On("IncWebSocketConn").Once()

			err := p.handleJoin(userID, connID, "", callsJoinData{
				CallsClientJoinData: CallsClientJoinData{
					ChannelID:      channelID,
					ExpectedPostID: postID,
				},
			})
			require.NoError(t, err)

			p.mut.RLock()
			require.NotNil(t, p.sessions[connID])
			p.mut.RUnlock()

			state, err := p.getCallState(channelID, true)
			require.NoError(t, err)
			require.NotNil(t, state)
			require.Equal(t, postID, state.Call.PostID)
			require.Len(t, state.sessions, 2)
			require.Contains(t, state.sessions, connID)

			// Leave so the session doesn't outlive the test.
			leftCh := make(chan struct{})
			mockMetrics.On("DecWebSocketConn").Run(func(_ mock.Arguments) { close(leftCh) }).Once()
			mockRTCMetrics.On("DecRTCSessions", "default").Once()
			mockRTCMetrics.On("IncRTCConnState", "closed").Once()
			mockMetrics.On("IncWebSocketEvent", "out", wsEventUserLeft).Once()
			mockAPI.On("PublishWebSocketEvent", wsEventUserLeft, map[string]any{"session_id": connID, "user_id": userID},
				&model.WebsocketBroadcast{ChannelId: channelID, ReliableClusterSend: true}).Once()
			mockAPI.On("GetChannel", channelID).Return(&model.Channel{
				Id:   channelID,
				Type: model.ChannelTypeOpen,
			}, nil).Once()
			mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil).Once()

			p.mut.RLock()
			close(p.sessions[connID].leaveCh)
			p.mut.RUnlock()

			select {
			case <-leftCh:
			case <-time.After(5 * time.Second):
				require.FailNow(t, "timed out waiting for the session to leave")
			}

			p.mut.RLock()
			require.Nil(t, p.sessions[connID])
			p.mut.RUnlock()
		})
	})
}

// TestHandleClientMsgVideoStats guards against the MM-69233 regression: the
// video on/off handler must persist Stats.HasUsedVideo and Props.VideoStartAt
// via UpdateCall. Because every handler reloads call state from the DB
// (lockCallReturnState -> getCallState), in-memory mutations that aren't
// written back are lost on the next handler invocation, the leave path, and
// call-end finalization — which is exactly how video metrics silently zeroed
// out. The assertions deliberately re-read state from the store to exercise
// that reload-from-DB boundary.
func TestHandleClientMsgVideoStats(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
		metrics:           mockMetrics,
		nodeID:            "nodeA",
		sessions:          map[string]*session{},
	}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)
	p.store = store

	// The handler relays to another node (handlerID != nodeID), so it goes
	// through the cluster message path rather than requiring a live RTC peer.
	const handlerID = "nodeB"

	mockAPI.On("LogDebug", "creating cluster mutex for call", "origin", mock.Anything, "channelID", mock.Anything)
	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil)
	mockAPI.On("KVDelete", mock.Anything).Return(nil)
	mockAPI.On("PublishWebSocketEvent", mock.Anything, mock.Anything, mock.Anything)
	mockAPI.On("PublishPluginClusterEvent", mock.Anything, mock.Anything).Return(nil)

	mockMetrics.On("IncWebSocketEvent", mock.AnythingOfType("string"), mock.AnythingOfType("string"))
	mockMetrics.On("IncClusterEvent", mock.AnythingOfType("string"))
	mockMetrics.On("ObserveClusterMutexGrabTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveClusterMutexLockedTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64"))

	// setupCall creates an active call with a single joined session and returns
	// its identifiers.
	setupCall := func(t *testing.T) (channelID, callID, connID, userID string) {
		t.Helper()
		channelID = model.NewId()
		callID = model.NewId()
		connID = model.NewId()
		userID = model.NewId()

		require.NoError(t, p.store.CreateCall(&public.Call{
			ID:        callID,
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   userID,
		}))
		require.NoError(t, p.store.CreateCallSession(&public.CallSession{
			ID:     connID,
			CallID: callID,
			UserID: userID,
			JoinAt: time.Now().UnixMilli(),
		}))
		return
	}

	t.Run("video on persists HasUsedVideo and VideoStartAt", func(t *testing.T) {
		defer ResetTestStore(t, p.store)

		channelID, callID, connID, userID := setupCall(t)
		us := &session{
			userID:         userID,
			channelID:      channelID,
			connID:         connID,
			originalConnID: connID,
			callID:         callID,
		}

		err := p.handleClientMsg(us, clientMessage{Type: clientMessageTypeVideoOn}, handlerID)
		require.NoError(t, err)

		// Re-read from the DB (fromWriter=false) to confirm the stats survived
		// the reload boundary that previously discarded them.
		state, err := p.getCallState(channelID, false)
		require.NoError(t, err)
		require.NotNil(t, state)
		require.True(t, state.Call.Stats.HasUsedVideo, "HasUsedVideo must be persisted")
		require.NotNil(t, state.Call.Props.VideoStartAt)
		require.Greater(t, state.Call.Props.VideoStartAt[connID], int64(0), "VideoStartAt must be persisted")
		require.True(t, state.sessions[connID].Video, "session video flag must be persisted")
	})

	t.Run("video off accumulates and persists VideoDuration", func(t *testing.T) {
		defer ResetTestStore(t, p.store)

		channelID, callID, connID, userID := setupCall(t)

		// Simulate a video that was turned on 10 seconds ago and persisted, as
		// the video_on handler would have done.
		call, err := p.store.GetActiveCallByChannelID(channelID, db.GetCallOpts{})
		require.NoError(t, err)
		call.Stats.HasUsedVideo = true
		call.Props.VideoStartAt = map[string]int64{connID: time.Now().Unix() - 10}
		require.NoError(t, p.store.UpdateCall(call))

		sess, err := p.store.GetCallSession(connID, db.GetCallSessionOpts{})
		require.NoError(t, err)
		sess.Video = true
		require.NoError(t, p.store.UpdateCallSession(sess))

		us := &session{
			userID:         userID,
			channelID:      channelID,
			connID:         connID,
			originalConnID: connID,
			callID:         callID,
		}

		err = p.handleClientMsg(us, clientMessage{Type: clientMessageTypeVideoOff}, handlerID)
		require.NoError(t, err)

		state, err := p.getCallState(channelID, false)
		require.NoError(t, err)
		require.NotNil(t, state)
		require.True(t, state.Call.Stats.HasUsedVideo, "HasUsedVideo must remain set")
		require.Greater(t, state.Call.Stats.VideoDuration, int64(0), "VideoDuration must be accumulated and persisted")
		require.NotContains(t, state.Call.Props.VideoStartAt, connID, "VideoStartAt entry must be cleared on video off")
		require.False(t, state.sessions[connID].Video, "session video flag must be cleared")
	})

	t.Run("screen off accumulates ScreenDuration across shares", func(t *testing.T) {
		defer ResetTestStore(t, p.store)

		channelID, callID, connID, userID := setupCall(t)

		// Simulate a first share that already lasted 10 seconds and a second
		// share that was started 5 seconds ago.
		call, err := p.store.GetActiveCallByChannelID(channelID, db.GetCallOpts{})
		require.NoError(t, err)
		call.Stats.HasUsedScreenShare = true
		call.Stats.ScreenDuration = 10
		call.Props.ScreenSharingSessionID = connID
		call.Props.ScreenStartAt = time.Now().Unix() - 5
		require.NoError(t, p.store.UpdateCall(call))

		us := &session{
			userID:         userID,
			channelID:      channelID,
			connID:         connID,
			originalConnID: connID,
			callID:         callID,
		}

		err = p.handleClientMsg(us, clientMessage{Type: clientMessageTypeScreenOff}, handlerID)
		require.NoError(t, err)

		state, err := p.getCallState(channelID, false)
		require.NoError(t, err)
		require.NotNil(t, state)
		require.GreaterOrEqual(t, state.Call.Stats.ScreenDuration, int64(15), "ScreenDuration must include earlier shares")
		require.Empty(t, state.Call.Props.ScreenSharingSessionID)
		require.Zero(t, state.Call.Props.ScreenStartAt)
	})
}

func TestHandleReconnect(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
		metrics:           mockMetrics,
		sessions:          map[string]*session{},
	}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)
	p.store = store

	// log.go prepends "origin"+value, so handleReconnect's opening LogDebug has 13 args.
	mockAPI.On("LogDebug", mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything)
	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil)
	mockMetrics.On("ObserveClusterMutexGrabTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveClusterMutexLockedTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64"))

	channelID := model.NewId()
	userID := model.NewId()
	connID := model.NewId()
	originalConnID := model.NewId()
	prevConnID := model.NewId()

	t.Run("forbidden", func(t *testing.T) {
		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(false).Once()
		err := p.handleReconnect(userID, connID, channelID, originalConnID, prevConnID, "")
		require.EqualError(t, err, "forbidden")
	})

	t.Run("no call ongoing", func(t *testing.T) {
		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()
		err := p.handleReconnect(userID, connID, channelID, originalConnID, prevConnID, "")
		require.EqualError(t, err, "no call ongoing")
	})

	t.Run("session not found in call state", func(t *testing.T) {
		defer ResetTestStore(t, p.store)

		callID := model.NewId()
		require.NoError(t, p.store.CreateCall(&public.Call{
			ID:        callID,
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   userID,
		}))

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()
		err := p.handleReconnect(userID, connID, channelID, originalConnID, prevConnID, "")
		require.EqualError(t, err, "session not found in call state")
	})

	t.Run("session belongs to different user", func(t *testing.T) {
		defer ResetTestStore(t, p.store)

		callID := model.NewId()
		require.NoError(t, p.store.CreateCall(&public.Call{
			ID:        callID,
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   userID,
		}))
		require.NoError(t, p.store.CreateCallSession(&public.CallSession{
			ID:     originalConnID,
			CallID: callID,
			UserID: model.NewId(), // different user owns this session
			JoinAt: time.Now().UnixMilli(),
		}))

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()
		err := p.handleReconnect(userID, connID, channelID, originalConnID, prevConnID, "")
		require.EqualError(t, err, "session not found in call state")
	})

	t.Run("already reconnected", func(t *testing.T) {
		defer ResetTestStore(t, p.store)

		callID := model.NewId()
		require.NoError(t, p.store.CreateCall(&public.Call{
			ID:        callID,
			CreateAt:  time.Now().UnixMilli(),
			ChannelID: channelID,
			StartAt:   time.Now().UnixMilli(),
			PostID:    model.NewId(),
			ThreadID:  model.NewId(),
			OwnerID:   userID,
		}))
		require.NoError(t, p.store.CreateCallSession(&public.CallSession{
			ID:     originalConnID,
			CallID: callID,
			UserID: userID,
			JoinAt: time.Now().UnixMilli(),
		}))

		// Session in memory with wsReconnected already set to 1.
		p.mut.Lock()
		p.sessions[connID] = &session{
			userID:    userID,
			channelID: channelID,
			connID:    connID,
			callID:    callID,
		}
		atomic.StoreInt32(&p.sessions[connID].wsReconnected, 1)
		p.mut.Unlock()
		defer func() {
			p.mut.Lock()
			delete(p.sessions, connID)
			p.mut.Unlock()
		}()

		mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()
		err := p.handleReconnect(userID, connID, channelID, originalConnID, prevConnID, "")
		require.EqualError(t, err, "session already reconnected")
	})
}

func TestWebSocketMessageHasBeenPostedReconnectError(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	p := Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
		metrics:           mockMetrics,
		sessions:          map[string]*session{},
	}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)
	p.store = store

	// log.go prepends "origin"+value, so handleReconnect's opening LogDebug has 13 args.
	mockAPI.On("LogDebug", mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything).Maybe()
	// LogWarn also prepends "origin"+value (2 extra args).
	mockAPI.On("LogWarn", mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything,
		mock.Anything).Maybe()
	// Mutex-related mocks are not exercised in the reconnect error path.
	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil).Maybe()
	mockMetrics.On("ObserveClusterMutexGrabTime", "mutex_call", mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("ObserveClusterMutexLockedTime", "mutex_call", mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64"))

	channelID := model.NewId()
	userID := model.NewId()
	connID := model.NewId()
	originalConnID := model.NewId()
	prevConnID := model.NewId()

	mockAPI.On("HasPermissionToChannel", userID, channelID, model.PermissionCreatePost).Return(true).Once()

	// wsEventError must be published back to the failing client.
	published := make(chan struct{})
	mockMetrics.On("IncWebSocketEvent", "out", wsEventError).Once()
	mockAPI.On("PublishWebSocketEvent", wsEventError,
		map[string]interface{}{"data": "no call ongoing", "connID": connID},
		&model.WebsocketBroadcast{ConnectionId: connID, ReliableClusterSend: true},
	).Run(func(_ mock.Arguments) { close(published) }).Return().Once()

	p.WebSocketMessageHasBeenPosted(connID, userID, &model.WebSocketRequest{
		Action: wsActionPrefix + clientMessageTypeReconnect,
		Data: map[string]interface{}{
			"channelID":      channelID,
			"originalConnID": originalConnID,
			"prevConnID":     prevConnID,
		},
		Session: model.Session{Id: model.NewId()},
	})

	select {
	case <-published:
	case <-time.After(5 * time.Second):
		t.Fatal("wsEventError was not published after reconnect failure")
	}

	mockAPI.AssertExpectations(t)
	mockMetrics.AssertExpectations(t)
}
