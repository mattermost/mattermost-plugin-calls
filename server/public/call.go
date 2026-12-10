// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package public

import (
	"fmt"
)

type Call struct {
	ID           string      `json:"id"`
	ChannelID    string      `json:"channel_id"`
	StartAt      int64       `json:"start_at"`
	EndAt        int64       `json:"end_at"`
	CreateAt     int64       `json:"create_at"`
	DeleteAt     int64       `json:"delete_at"`
	Title        string      `json:"title"`
	PostID       string      `json:"post_id"`
	ThreadID     string      `json:"thread_id"`
	OwnerID      string      `json:"owner_id"`
	Participants StringArray `json:"participants"`
	Stats        CallStats   `json:"stats"`
	Props        CallProps   `json:"props"`
}

func (c *Call) IsValid() error {
	if c == nil {
		return fmt.Errorf("should not be nil")
	}

	if c.ID == "" {
		return fmt.Errorf("invalid ID: should not be empty")
	}

	if c.ChannelID == "" {
		return fmt.Errorf("invalid ChannelID: should not be empty")
	}

	if c.StartAt == 0 {
		return fmt.Errorf("invalid StartAt: should be > 0")
	}

	if c.CreateAt == 0 {
		return fmt.Errorf("invalid CreateAt: should be > 0")
	}

	if c.DeleteAt != 0 {
		return fmt.Errorf("invalid DeleteAt: should be zero")
	}

	if c.OwnerID == "" {
		return fmt.Errorf("invalid OwnerID: should not be empty")
	}

	return nil
}

func (c Call) GetHostID() string {
	if len(c.Props.Hosts) == 0 {
		return ""
	}
	return c.Props.Hosts[0]
}

type CallProps struct {
	Hosts                  []string            `json:"hosts,omitempty"`
	ScreenSharingSessionID string              `json:"screen_sharing_session_id,omitempty"`
	DismissedNotification  map[string]bool     `json:"dismissed_notification,omitempty"`
	ScreenStartAt          int64               `json:"screen_start_at,omitempty"`
	NodeID                 string              `json:"node_id,omitempty"`
	Participants           map[string]struct{} `json:"participants,omitempty"`
	HostLockedUserID       string              `json:"host_locked_user_id,omitempty"`

	// Phone-call fields. Type is "phone" for calls placed via /phone-call.
	// PhoneNumber is the normalized E.164 number; DisplayNumber is the
	// user-supplied form (may include formatting characters). DisplayLabel
	// names the number (e.g. the profile attribute it came from) and
	// TargetUserID is the Mattermost user the number belongs to, when known.
	Type          string `json:"type,omitempty"`
	PhoneNumber   string `json:"phone_number,omitempty"`
	DisplayNumber string `json:"display_number,omitempty"`
	DisplayLabel  string `json:"display_label,omitempty"`
	TargetUserID  string `json:"target_user_id,omitempty"`

	// DialSessionID is set by /phone-call to the caller's session and cleared,
	// exactly once, when that session is first confirmed. That confirmation is
	// what triggers the dial, so the phone leg never exists before the caller is
	// in the room, and no other session can trigger it.
	DialSessionID string `json:"dial_session_id,omitempty"`

	// VideoStartAt maps a session ID to the unix time (seconds) its camera went
	// live. It exists only to derive Stats.VideoDuration.
	VideoStartAt map[string]int64 `json:"video_start_at,omitempty"`
}

type CallStats struct {
	ScreenDuration int64 `json:"screen_duration,omitempty"`
	// VideoDuration is cumulative participant-seconds a camera track is published,
	// including while it is muted. Written from camera track events.
	VideoDuration int64 `json:"video_duration,omitempty"`
	// HasUsedVideo is set once any participant enables video. Written from camera track events.
	HasUsedVideo bool `json:"has_used_video,omitempty"`
	// HasUsedScreenShare is set once any participant shares their screen.
	HasUsedScreenShare bool `json:"has_used_screen_share,omitempty"`
}

// StartVideo records that a session's camera went live. It reports whether the
// call changed; a repeated publish keeps the original start.
func (c *Call) StartVideo(sessionID string, now int64) bool {
	c.Stats.HasUsedVideo = true
	if _, ok := c.Props.VideoStartAt[sessionID]; ok {
		return false
	}
	if c.Props.VideoStartAt == nil {
		c.Props.VideoStartAt = map[string]int64{}
	}
	c.Props.VideoStartAt[sessionID] = now
	return true
}

// BankVideo adds a session's open camera interval to Stats.VideoDuration. It
// reports whether there was one.
func (c *Call) BankVideo(sessionID string, now int64) bool {
	startAt, ok := c.Props.VideoStartAt[sessionID]
	if !ok {
		return false
	}
	if now > startAt {
		c.Stats.VideoDuration += now - startAt
	}
	delete(c.Props.VideoStartAt, sessionID)
	return true
}

// BankAllVideo closes every open camera interval, as when the call ends.
func (c *Call) BankAllVideo(now int64) {
	for sessionID := range c.Props.VideoStartAt {
		c.BankVideo(sessionID, now)
	}
	c.Props.VideoStartAt = nil
}
