// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"reflect"
	"strconv"
	"strings"
	"unicode"

	"github.com/mattermost/mattermost-plugin-calls/server/license"

	transcriber "github.com/mattermost/calls-transcriber/cmd/transcriber/config"

	"github.com/mattermost/mattermost/server/public/model"
)

// configuration captures the plugin's external configuration as exposed in the Mattermost server
// configuration, as well as values computed from the configuration. Any public fields will be
// deserialized from the Mattermost server configuration in OnConfigurationChange.
//
// As plugins are inherently concurrent (hooks being called asynchronously), and the plugin
// configuration can change at any time, access to the configuration must be synchronized. The
// strategy used in this plugin is to guard a pointer to the configuration, and clone the entire
// struct whenever it changes. You may replace this with whatever strategy you choose.
//
// If you add non-reference types to your configuration struct, be sure to rewrite Clone as a deep
// copy appropriate for your types.
type configuration struct {
	// The URL to a running calls-offloader job service instance.
	JobServiceURL string
	// The audio and video quality of call recordings.
	RecordingQuality string
	// Ringing is default off (for now -- 8.0), allow sysadmins to turn it on.
	// When set to true it enables ringing for DM/GM channels.
	EnableRinging *bool
	// The speech-to-text model size to use to transcribe calls.
	TranscriberModelSize transcriber.ModelSize
	// The speech-to-text API to use to transcribe calls.
	TranscribeAPI transcriber.TranscribeAPI
	// Azure Speech Services API key
	TranscribeAPIAzureSpeechKey string
	// Azure Speech Services API region
	TranscribeAPIAzureSpeechRegion string
	// The number of threads to use to transcriber calls.
	TranscriberNumThreads *int
	// The public URL of the LiveKit server handed to clients (e.g. wss://livekit.example.com).
	LiveKitURL string
	// The private URL the plugin server uses to reach LiveKit (e.g. ws://livekit-server.livekit.svc.cluster.local).
	// Falls back to LiveKitURL when empty.
	LiveKitPrivateURL string
	// The API key used to authenticate with the LiveKit server.
	LiveKitAPIKey string
	// The API secret used to authenticate with the LiveKit server.
	LiveKitAPISecret string
	// SIP outbound trunk ID for outbound phone calls (e.g., ST_xxx). Empty disables outbound dialing.
	LiveKitSIPOutboundTrunkID string
	// How the outbound SIP trunk is provided: sipTrunkModeExisting (use LiveKitSIPOutboundTrunkID as-is)
	// or sipTrunkModeManaged (the plugin creates/updates the trunk from the fields below).
	SIPTrunkMode string
	// Managed trunk: host the SIP bridge sends the INVITE to (no "sip:" prefix).
	SIPTrunkAddress string
	// Managed trunk: the caller-ID number (E.164). It must be attached to the trunk at the SIP provider.
	SIPTrunkNumber string
	// Managed trunk: SIP auth credentials. May be empty for an unauthenticated provider.
	SIPTrunkAuthUsername string
	SIPTrunkAuthPassword string
	// Calls v1 secrets. Unused by v2; declared (hidden in the System Console) only so
	// they are masked in admin config and env responses while v2 is installed.
	// Keys must match v1 exactly.
	TURNStaticAuthSecret string
	ICEServersConfigs    string
	// Managed trunk: SIP signaling transport (auto, udp, tcp, tls).
	SIPTrunkTransport string
	// Managed trunk: SRTP media encryption (disable, allow, require). Carriers requiring
	// TLS signaling generally require encrypted media too.
	SIPTrunkMediaEncryption string
	// Country calling code (digits only, no '+') applied to bare national-format numbers, e.g. "1".
	// Empty means no country code is added (e.g. a closed network such as DSN).
	SIPTrunkDefaultCountryCode string
	// Numbers with at most this many digits are treated as PBX extensions and dialed as-is. 0 disables.
	SIPTrunkExtensionMaxDigits int
	// When set to true, only numbers in SIPOutboundAllowlist may be dialed. Intended for dev/test environments.
	EnableSIPOutboundAllowlist *bool
	// Newline-separated list of E.164 phone numbers permitted for outbound dialing when the allowlist is enabled.
	SIPOutboundAllowlist string
	// Semicolon/comma-separated list of team URL-names whose members may place outbound phone calls.
	// Empty means all authenticated users may dial.
	LiveKitSIPOutboundAllowedTeams string
	// When set to true live captions will be enabled when starting transcription jobs.
	EnableLiveCaptions *bool
	// The speech-to-text model size to use to transcribe live captions.
	LiveCaptionsModelSize transcriber.ModelSize
	// The number of transcribers to use for processing audio tracks into live captions.
	LiveCaptionsNumTranscribers *int
	// The number of threads per transcriber to use for processing audio tracks into live captions.
	LiveCaptionsNumThreadsPerTranscriber *int
	// The language to be passed to the live captions transcriber.
	LiveCaptionsLanguage string

	ClientConfig
}

type ClientConfig struct {
	// AllowEnableCalls is always true. DO NOT REMOVE; needed for mobile backward compatibility.
	// It allows channel admins to enable or disable calls in their channels.
	// It also allows participants of DMs/GMs to enable or disable calls.
	AllowEnableCalls *bool
	// DefaultEnabled is required for clients; it is called 'TestMode' in the client, such that:
	// TestMode="off" -> DefaultEnabled=true
	// TestMode="on" -> DefaultEnabled=false
	// When TestMode is set to off (DefaultEnabled=true), calls will be possible in all channels where they are not explicitly disabled.
	DefaultEnabled *bool
	// The maximum number of participants that can join a call. The zero value
	// means unlimited.
	MaxCallParticipants *int
	// When set to true it allows call participants to share their screen.
	AllowScreenSharing *bool
	// When set to true it allows participants in DM calls to publish their camera.
	EnableDMVideo *bool
	// When set to true it allows participants in group message and channel calls to publish their camera.
	EnableMultiPartyVideo *bool
	// When set to true it enables the call recordings functionality
	EnableRecordings *bool
	// When set to true it enables the call transcriptions functionality
	EnableTranscriptions *bool
	// When set to true it enables the live captions functionality
	EnableLiveCaptions *bool
	// The maximum duration (in minutes) for call recordings.
	MaxRecordingDuration *int
	// When set to true it enables ringing for DM/GM channels.
	EnableRinging *bool
	// When set to true it enables outbound SIP phone dialing. Requires a configured
	// LiveKitSIPOutboundTrunkID; this toggle disables dialing without clearing it.
	EnableSIPOutbound *bool
	// (Cloud) License information that isn't exposed to clients yet on the webapp
	SkuShortName string `json:"sku_short_name"`
	// Let the server determine whether or not host controls are allowed (through license checks or otherwise)
	HostControlsAllowed bool
	// Let the server determine whether or not outbound SIP dialing is allowed (through license checks or otherwise)
	SIPOutboundAllowed bool
	// Let the server determine whether or not group calls are allowed (through license checks or otherwise)
	GroupCallsAllowed bool
	// Let the server determine whether or not multi-party video is allowed (through license checks or otherwise)
	MultiPartyVideoAllowed bool
	// Whether the server runs in FIPS mode, in which case recordings, transcriptions and live captions are unavailable.
	FIPSEnabled bool
}

const (
	defaultRecDurationMinutes = 60
	minRecDurationMinutes     = 15
	maxRecDurationMinutes     = 180

	// LiveKit's recommended minimum. Also keeps HMAC keys above the FIPS
	// minimum of 14 bytes, below which signing panics on a FIPS server.
	minLiveKitAPISecretLength = 32
)

func (c *configuration) SetDefaults() {
	c.AllowEnableCalls = model.NewPointer(true)

	if c.DefaultEnabled == nil {
		c.DefaultEnabled = model.NewPointer(false)
	}
	if c.MaxCallParticipants == nil {
		c.MaxCallParticipants = model.NewPointer(0) // unlimited
	}
	if c.AllowScreenSharing == nil {
		c.AllowScreenSharing = model.NewPointer(true)
	}
	if c.EnableDMVideo == nil {
		c.EnableDMVideo = model.NewPointer(false)
	}
	if c.EnableMultiPartyVideo == nil {
		c.EnableMultiPartyVideo = model.NewPointer(false)
	}
	if c.EnableRecordings == nil {
		c.EnableRecordings = model.NewPointer(false)
	}
	if c.EnableTranscriptions == nil {
		c.EnableTranscriptions = model.NewPointer(false)
	}
	if c.TranscriberNumThreads == nil {
		c.TranscriberNumThreads = model.NewPointer(transcriber.NumThreadsDefault)
	}
	if c.MaxRecordingDuration == nil {
		c.MaxRecordingDuration = model.NewPointer(defaultRecDurationMinutes)
	}
	if c.RecordingQuality == "" {
		c.RecordingQuality = "medium"
	}
	if c.EnableRinging == nil {
		c.EnableRinging = model.NewPointer(false)
	}
	if c.EnableSIPOutbound == nil {
		c.EnableSIPOutbound = model.NewPointer(false)
	}
	if c.EnableSIPOutboundAllowlist == nil {
		c.EnableSIPOutboundAllowlist = model.NewPointer(false)
	}
	if c.SIPTrunkMode == "" {
		c.SIPTrunkMode = sipTrunkModeExisting
	}
	if c.SIPTrunkTransport == "" {
		c.SIPTrunkTransport = sipTrunkTransportDefault
	}
	if c.SIPTrunkMediaEncryption == "" {
		c.SIPTrunkMediaEncryption = sipTrunkMediaEncryptionDefault
	}
	if c.TranscriberModelSize == "" {
		c.TranscriberModelSize = transcriber.ModelSizeDefault
	}
	if c.TranscribeAPI == "" {
		c.TranscribeAPI = transcriber.TranscribeAPIDefault
	}
	if c.EnableLiveCaptions == nil {
		c.EnableLiveCaptions = model.NewPointer(false)
	}
	if c.LiveCaptionsModelSize == "" {
		c.LiveCaptionsModelSize = transcriber.LiveCaptionsModelSizeDefault
	}
	if c.LiveCaptionsNumTranscribers == nil {
		c.LiveCaptionsNumTranscribers = model.NewPointer(transcriber.LiveCaptionsNumTranscribersDefault)
	}
	if c.LiveCaptionsNumThreadsPerTranscriber == nil {
		c.LiveCaptionsNumThreadsPerTranscriber = model.NewPointer(transcriber.LiveCaptionsNumThreadsPerTranscriberDefault)
	}
	if c.LiveCaptionsLanguage == "" {
		c.LiveCaptionsLanguage = transcriber.LiveCaptionsLanguageDefault
	}
}

func (c *configuration) IsValid() error {
	if c.MaxCallParticipants == nil || *c.MaxCallParticipants < 0 {
		return fmt.Errorf("MaxCallParticipants is not valid")
	}

	if c.MaxRecordingDuration == nil || *c.MaxRecordingDuration < minRecDurationMinutes || *c.MaxRecordingDuration > maxRecDurationMinutes {
		return fmt.Errorf("MaxRecordingDuration is not valid: range should be [%d, %d]", minRecDurationMinutes, maxRecDurationMinutes)
	}

	if _, ok := recorderBaseConfigs[c.RecordingQuality]; !ok {
		return fmt.Errorf("RecordingQuality is not valid")
	}

	if s := c.LiveKitAPISecret; s != "" && len(s) < minLiveKitAPISecretLength {
		return fmt.Errorf("LiveKitAPISecret is not valid: must be at least %d characters", minLiveKitAPISecretLength)
	}

	if c.transcriptionsEnabled() {
		if ok := c.TranscriberModelSize.IsValid(); !ok {
			return fmt.Errorf("TranscriberModelSize is not valid")
		}

		if ok := c.TranscribeAPI.IsValid(); !ok {
			return fmt.Errorf("TranscribeAPI is not valid")
		}

		if c.TranscriberNumThreads == nil || *c.TranscriberNumThreads <= 0 {
			return fmt.Errorf("TranscriberNumThreads is not valid: should be greater than 0")
		}
	}

	if c.liveCaptionsEnabled() {
		if ok := c.LiveCaptionsModelSize.IsValid(); !ok {
			return fmt.Errorf("LiveCaptionsModelSize is not valid")
		}
		// Note: we're only testing for gross validity here; actual validity of threads vs. cpus is done
		// in the transcriber's validity checks (when it has numCPUs)
		if c.LiveCaptionsNumTranscribers == nil || *c.LiveCaptionsNumTranscribers <= 0 {
			return fmt.Errorf("LiveCaptionsNumTranscribers is not valid: should be greater than 0")
		}

		if c.LiveCaptionsNumThreadsPerTranscriber == nil || *c.LiveCaptionsNumThreadsPerTranscriber <= 0 {
			return fmt.Errorf("LiveCaptionsNumThreadsPerTranscriber is not valid: should be greater than 0")
		}
		if c.LiveCaptionsLanguage != "" && len(c.LiveCaptionsLanguage) != 2 {
			return fmt.Errorf("LiveCaptionsLanguage is not valid: should be a 2-letter ISO 639 set 1 language code, or blank for default")
		}
	}

	if cc := c.SIPTrunkDefaultCountryCode; cc != "" {
		if len(cc) > 3 || strings.Trim(cc, "0123456789") != "" || cc[0] == '0' {
			return fmt.Errorf("SIPTrunkDefaultCountryCode is not valid: should be 1-3 digits with no leading zero or '+', or blank")
		}
	}
	if c.SIPTrunkExtensionMaxDigits < 0 || c.SIPTrunkExtensionMaxDigits > 9 {
		return fmt.Errorf("SIPTrunkExtensionMaxDigits is not valid: should be between 0 and 9")
	}

	if c.sipTrunkManaged() {
		if err := c.validateManagedSIPTrunk(); err != nil {
			return err
		}
	}

	return nil
}

// Clone copies the configuration.
func (c *configuration) Clone() *configuration {
	var cfg configuration

	cfg.JobServiceURL = c.JobServiceURL
	cfg.RecordingQuality = c.RecordingQuality
	cfg.TranscriberModelSize = c.TranscriberModelSize
	cfg.TranscribeAPI = c.TranscribeAPI
	cfg.TranscribeAPIAzureSpeechKey = c.TranscribeAPIAzureSpeechKey
	cfg.TranscribeAPIAzureSpeechRegion = c.TranscribeAPIAzureSpeechRegion
	cfg.LiveCaptionsModelSize = c.LiveCaptionsModelSize
	cfg.LiveCaptionsLanguage = c.LiveCaptionsLanguage
	cfg.LiveKitURL = c.LiveKitURL
	cfg.LiveKitPrivateURL = c.LiveKitPrivateURL
	cfg.LiveKitAPIKey = c.LiveKitAPIKey
	cfg.LiveKitAPISecret = c.LiveKitAPISecret
	cfg.LiveKitSIPOutboundTrunkID = c.LiveKitSIPOutboundTrunkID
	cfg.SIPTrunkMode = c.SIPTrunkMode
	cfg.SIPTrunkAddress = c.SIPTrunkAddress
	cfg.SIPTrunkNumber = c.SIPTrunkNumber
	cfg.SIPTrunkAuthUsername = c.SIPTrunkAuthUsername
	cfg.SIPTrunkAuthPassword = c.SIPTrunkAuthPassword
	cfg.TURNStaticAuthSecret = c.TURNStaticAuthSecret
	cfg.ICEServersConfigs = c.ICEServersConfigs
	cfg.SIPTrunkTransport = c.SIPTrunkTransport
	cfg.SIPTrunkMediaEncryption = c.SIPTrunkMediaEncryption
	cfg.SIPTrunkDefaultCountryCode = c.SIPTrunkDefaultCountryCode
	cfg.SIPTrunkExtensionMaxDigits = c.SIPTrunkExtensionMaxDigits
	cfg.SIPOutboundAllowlist = c.SIPOutboundAllowlist
	cfg.LiveKitSIPOutboundAllowedTeams = c.LiveKitSIPOutboundAllowedTeams

	// AllowEnableCalls is always true
	cfg.AllowEnableCalls = model.NewPointer(true)

	if c.DefaultEnabled != nil {
		cfg.DefaultEnabled = model.NewPointer(*c.DefaultEnabled)
	}

	if c.MaxCallParticipants != nil {
		cfg.MaxCallParticipants = model.NewPointer(*c.MaxCallParticipants)
	}

	if c.AllowScreenSharing != nil {
		cfg.AllowScreenSharing = model.NewPointer(*c.AllowScreenSharing)
	}

	if c.EnableDMVideo != nil {
		cfg.EnableDMVideo = model.NewPointer(*c.EnableDMVideo)
	}

	if c.EnableMultiPartyVideo != nil {
		cfg.EnableMultiPartyVideo = model.NewPointer(*c.EnableMultiPartyVideo)
	}

	if c.EnableRecordings != nil {
		cfg.EnableRecordings = model.NewPointer(*c.EnableRecordings)
	}

	if c.EnableTranscriptions != nil {
		cfg.EnableTranscriptions = model.NewPointer(*c.EnableTranscriptions)
	}

	if c.TranscriberNumThreads != nil {
		cfg.TranscriberNumThreads = model.NewPointer(*c.TranscriberNumThreads)
	}

	if c.EnableLiveCaptions != nil {
		cfg.EnableLiveCaptions = model.NewPointer(*c.EnableLiveCaptions)
	}

	if c.MaxRecordingDuration != nil {
		cfg.MaxRecordingDuration = model.NewPointer(*c.MaxRecordingDuration)
	}

	if c.EnableRinging != nil {
		cfg.EnableRinging = model.NewPointer(*c.EnableRinging)
	}

	if c.EnableSIPOutbound != nil {
		cfg.EnableSIPOutbound = model.NewPointer(*c.EnableSIPOutbound)
	}

	if c.EnableSIPOutboundAllowlist != nil {
		cfg.EnableSIPOutboundAllowlist = model.NewPointer(*c.EnableSIPOutboundAllowlist)
	}

	if c.LiveCaptionsNumTranscribers != nil {
		cfg.LiveCaptionsNumTranscribers = model.NewPointer(*c.LiveCaptionsNumTranscribers)
	}

	if c.LiveCaptionsNumThreadsPerTranscriber != nil {
		cfg.LiveCaptionsNumThreadsPerTranscriber = model.NewPointer(*c.LiveCaptionsNumThreadsPerTranscriber)
	}

	return &cfg
}

func (c *configuration) getLiveKitURL() string {
	if url := os.Getenv("MM_CALLS_LIVEKIT_URL"); url != "" {
		return url
	}
	return c.LiveKitURL
}

// getLiveKitPrivateURL returns the URL the plugin server uses for its own
// LiveKit API calls (room administration, SIP). In Kubernetes this is
// typically an in-cluster service address that clients cannot reach. Falls
// back to the public URL when unset.
func (c *configuration) getLiveKitPrivateURL() string {
	if url := os.Getenv("MM_CALLS_LIVEKIT_PRIVATE_URL"); url != "" {
		return url
	}
	if c.LiveKitPrivateURL != "" {
		return c.LiveKitPrivateURL
	}
	return c.getLiveKitURL()
}

// getLiveKitURLForBot returns the LiveKit signaling URL handed to bot
// (recorder/transcriber) job containers. They run in an environment that may not
// share the browser's network view of LiveKit (e.g. host.docker.internal vs
// localhost in local dev), so MM_CALLS_RECORDER_LIVEKIT_URL can override the URL
// returned to bot token requests. Falls back to the standard URL when unset,
// which is the common production case where one URL is reachable by everyone.
func (c *configuration) getLiveKitURLForBot() string {
	if url := os.Getenv("MM_CALLS_RECORDER_LIVEKIT_URL"); url != "" {
		return url
	}
	return c.getLiveKitURL()
}

func (c *configuration) getJobServiceURL() string {
	if url := os.Getenv("MM_CALLS_JOB_SERVICE_URL"); url != "" {
		return url
	}
	return c.JobServiceURL
}

// recordingsEnabled also gates transcriptions and live captions, which depend
// on it. All three are off in FIPS mode because their job images aren't FIPS
// compliant.
func (c *configuration) recordingsEnabled() bool {
	if fipsEnabled() {
		return false
	}
	if c.EnableRecordings != nil && *c.EnableRecordings {
		return true
	}
	return false
}

func (c *configuration) transcriptionsEnabled() bool {
	if c.recordingsEnabled() && c.EnableTranscriptions != nil && *c.EnableTranscriptions {
		return true
	}
	return false
}

func (c *configuration) liveCaptionsEnabled() bool {
	if c.recordingsEnabled() && c.transcriptionsEnabled() &&
		c.EnableLiveCaptions != nil && *c.EnableLiveCaptions {
		return true
	}
	return false
}

func (c *configuration) dmVideoEnabled() bool {
	return c.EnableDMVideo != nil && *c.EnableDMVideo
}

func (c *configuration) multiPartyVideoEnabled() bool {
	return c.EnableMultiPartyVideo != nil && *c.EnableMultiPartyVideo
}

// cameraAllowed reports whether a participant in a call of the given channel
// and call type may publish their camera. Phone calls live in the user's DM
// with the bot but are audio only. Group message and channel calls also need
// the license to allow multi-party video.
func (c *configuration) cameraAllowed(channelType model.ChannelType, callType string, multiPartyVideoAllowed bool) bool {
	if callType == callTypePhone {
		return false
	}
	switch channelType {
	case model.ChannelTypeDirect:
		return c.dmVideoEnabled()
	case model.ChannelTypeGroup, model.ChannelTypeOpen, model.ChannelTypePrivate:
		return c.multiPartyVideoEnabled() && multiPartyVideoAllowed
	default:
		return false
	}
}

func (p *Plugin) getClientConfig(c *configuration) ClientConfig {
	skuShortName := "starter"
	license := p.API.GetLicense()
	if license != nil {
		skuShortName = license.SkuShortName
	}

	enableRecordings, enableTranscriptions, enableLiveCaptions := c.EnableRecordings, c.EnableTranscriptions, c.EnableLiveCaptions
	if fipsEnabled() {
		// Override only in FIPS mode, so non-FIPS clients keep getting the stored values.
		enableRecordings, enableTranscriptions, enableLiveCaptions = model.NewPointer(false), model.NewPointer(false), model.NewPointer(false)
	}

	return ClientConfig{
		AllowEnableCalls:       model.NewPointer(true), // always true
		DefaultEnabled:         c.DefaultEnabled,
		MaxCallParticipants:    c.MaxCallParticipants,
		AllowScreenSharing:     c.AllowScreenSharing,
		EnableDMVideo:          c.EnableDMVideo,
		EnableMultiPartyVideo:  c.EnableMultiPartyVideo,
		EnableRecordings:       enableRecordings,
		EnableTranscriptions:   enableTranscriptions,
		EnableLiveCaptions:     enableLiveCaptions,
		FIPSEnabled:            fipsEnabled(),
		MaxRecordingDuration:   c.MaxRecordingDuration,
		EnableRinging:          c.EnableRinging,
		EnableSIPOutbound:      c.EnableSIPOutbound,
		SkuShortName:           skuShortName,
		SIPOutboundAllowed:     p.licenseChecker.SIPOutboundAllowed(),
		HostControlsAllowed:    p.licenseChecker.HostControlsAllowed(),
		GroupCallsAllowed:      p.licenseChecker.GroupCallsAllowed(),
		MultiPartyVideoAllowed: p.licenseChecker.MultiPartyVideoAllowed(),
	}
}

func (p *Plugin) getAdminClientConfig(c *configuration) configuration {
	p.configurationLock.Lock()
	defer p.configurationLock.Unlock()

	cfg := p.configuration.Clone()
	cfg.ClientConfig = p.getClientConfig(c)
	cfg.TranscribeAPIAzureSpeechKey = maskSecret(cfg.TranscribeAPIAzureSpeechKey)
	cfg.LiveKitAPISecret = maskSecret(cfg.LiveKitAPISecret)
	cfg.SIPTrunkAuthPassword = maskSecret(cfg.SIPTrunkAuthPassword)
	cfg.TURNStaticAuthSecret = maskSecret(cfg.TURNStaticAuthSecret)
	cfg.ICEServersConfigs = maskSecret(cfg.ICEServersConfigs)

	return *cfg
}

var secretSettingKeys = []string{"TranscribeAPIAzureSpeechKey", "LiveKitAPISecret", "SIPTrunkAuthPassword", "TURNStaticAuthSecret", "ICEServersConfigs"}

func maskSecret(s string) string {
	if s == "" {
		return ""
	}
	return model.FakeSetting
}

// getConfiguration retrieves the active configuration under lock, making it safe to use
// concurrently. The active configuration may change underneath the client of this method, but
// the struct returned by this API call is considered immutable.
func (p *Plugin) getConfiguration() *configuration {
	p.configurationLock.Lock()
	defer p.configurationLock.Unlock()

	if p.configuration == nil {
		p.configuration = new(configuration)
		p.configuration.SetDefaults()
	}

	return p.configuration.Clone()
}

// setConfiguration replaces the active configuration under lock.
//
// Do not call setConfiguration while holding the configurationLock, as sync.Mutex is not
// reentrant. In particular, avoid using the plugin API entirely, as this may in turn trigger a
// hook back into the plugin. If that hook attempts to acquire this lock, a deadlock may occur.
//
// This method panics if setConfiguration is called with the existing configuration. This almost
// certainly means that the configuration was modified without being cloned and may result in
// an unsafe access.
func (p *Plugin) setConfiguration(configuration *configuration) error {
	p.configurationLock.Lock()
	defer p.configurationLock.Unlock()

	if p.configuration == nil && configuration != nil {
		p.setOverrides(configuration)
	}

	if configuration != nil && p.configuration == configuration {
		// Ignore assignment if the configuration struct is empty. Go will optimize the
		// allocation for same to point at the same memory address, breaking the check
		// above.
		if reflect.ValueOf(*configuration).NumField() == 0 {
			return nil
		}

		return errors.New("setConfiguration called with the existing configuration")
	}

	if err := configuration.IsValid(); err != nil {
		return fmt.Errorf("setConfiguration: configuration is not valid: %w", err)
	}

	p.configuration = configuration

	return nil
}

// OnConfigurationChange is invoked when configuration changes may have been made.
func (p *Plugin) OnConfigurationChange() error {
	serverConfig := p.API.GetConfig()
	if serverConfig == nil {
		p.LogError("OnConfigurationChange: failed to get server config")
	}

	if err := p.loadConfig(); err != nil {
		return fmt.Errorf("OnConfigurationChange: failed to load config: %w", err)
	}

	p.reconcileSIPTrunkAsync()

	return nil
}

func (p *Plugin) loadConfig() error {
	cfg := new(configuration)

	// Load the public configuration fields from the Mattermost server configuration.
	if err := p.API.LoadPluginConfiguration(cfg); err != nil {
		return fmt.Errorf("loadConfig: failed to load plugin configuration: %w", err)
	}

	// Set defaults in case anything is missing.
	cfg.SetDefaults()

	// Permanently override with envVar and cloud overrides.
	p.setOverrides(cfg)

	return p.setConfiguration(cfg)
}

func (p *Plugin) ConfigurationWillBeSaved(newCfg *model.Config) (*model.Config, error) {
	p.LogDebug("ConfigurationWillBeSaved")

	if newCfg == nil {
		p.LogWarn("newCfg should not be nil")
		return nil, nil
	}

	configData := newCfg.PluginSettings.Plugins[manifest.Id]

	appErr := model.NewAppError("saveConfig", "app.save_config.error", nil, "", http.StatusBadRequest)
	appErr.SkipTranslation = true

	// Fields marked "secret": true in plugin.json are sanitized to model.FakeSetting by
	// Mattermost before being passed to this hook. Work on a copy with those fields removed
	// so they are skipped during unmarshal and validation without mutating newCfg (which
	// the server will save). The fields were already valid when originally saved.
	configDataForValidation := make(map[string]any, len(configData))
	maps.Copy(configDataForValidation, configData)
	for k, v := range configDataForValidation {
		if v == model.FakeSetting {
			delete(configDataForValidation, k)
		}
	}

	js, err := json.Marshal(configDataForValidation)
	if err != nil {
		err = fmt.Errorf("failed to marshal config data: %w", err)
		p.LogError(err.Error())
		appErr.Message = err.Error()
		return nil, appErr
	}

	var cfg configuration
	if err := json.Unmarshal(js, &cfg); err != nil {
		err = fmt.Errorf("failed to unmarshal config data: %w", err)
		p.LogError(err.Error())
		appErr.Message = err.Error()
		return nil, appErr
	}

	// Setting defaults prevents errors in case the plugin is updated after a new
	// setting has been added. In this case the default value will be used.
	cfg.SetDefaults()

	if err := cfg.IsValid(); err != nil {
		appErr.Message = err.Error()
		return nil, appErr
	}

	return nil, nil
}

func (p *Plugin) setOverrides(cfg *configuration) {
	p.configEnvOverrides = p.applyEnvOverrides(cfg, "MM_CALLS")

	cfg.AllowEnableCalls = model.NewPointer(true)

	if l := p.API.GetLicense(); l != nil && license.IsCloud(l) {
		// On Cloud installations we want calls enabled in all channels so we
		// override it since the plugin's default is now false.
		*cfg.DefaultEnabled = true
	}

	// nolint:revive
	if maxPart := os.Getenv("MM_CALLS_MAX_CALL_PARTICIPANTS"); maxPart != "" {
		// Nothing to do because we parsed this already through applyEnvOverrides.
	} else if maxPart := os.Getenv("MM_CALLS_MAX_PARTICIPANTS"); maxPart != "" {
		// v1.8.0 (MM-62732) MM_CALLS_MAX_PARTICIPANTS is DEPRECATED in favor of MM_CALLS_MAX_CALL_PARTICIPANTS.
		// Allow env var to permanently override system console settings
		if maxVal, err := strconv.Atoi(maxPart); err == nil {
			*cfg.MaxCallParticipants = maxVal
		} else {
			p.LogError("setOverrides", "failed to parse MM_CALLS_MAX_PARTICIPANTS", err.Error())
		}
	} else if l := p.API.GetLicense(); l != nil && license.IsCloud(l) {
		// otherwise, if this is a cloud installation, set it at the default
		if license.IsCloudStarter(l) {
			*cfg.MaxCallParticipants = cloudStarterMaxParticipantsDefault
		} else {
			*cfg.MaxCallParticipants = cloudPaidMaxParticipantsDefault
		}
	}

	cfg.JobServiceURL = strings.TrimSpace(cfg.JobServiceURL)
	cfg.LiveKitURL = strings.TrimSpace(cfg.LiveKitURL)
	cfg.LiveKitPrivateURL = strings.TrimSpace(cfg.LiveKitPrivateURL)
	cfg.LiveKitSIPOutboundTrunkID = strings.TrimSpace(cfg.LiveKitSIPOutboundTrunkID)
	cfg.SIPTrunkMode = strings.TrimSpace(cfg.SIPTrunkMode)
	cfg.SIPTrunkAddress = strings.TrimSpace(cfg.SIPTrunkAddress)
	cfg.SIPTrunkNumber = strings.TrimSpace(cfg.SIPTrunkNumber)
	cfg.SIPTrunkAuthUsername = strings.TrimSpace(cfg.SIPTrunkAuthUsername)
	cfg.SIPTrunkDefaultCountryCode = strings.TrimPrefix(strings.TrimSpace(cfg.SIPTrunkDefaultCountryCode), "+")
	cfg.SIPTrunkTransport = strings.ToLower(strings.TrimSpace(cfg.SIPTrunkTransport))
	cfg.SIPTrunkMediaEncryption = strings.ToLower(strings.TrimSpace(cfg.SIPTrunkMediaEncryption))
	cfg.LiveKitSIPOutboundAllowedTeams = strings.TrimSpace(cfg.LiveKitSIPOutboundAllowedTeams)
}

func (c *configuration) sipOutboundAllowlistEnabled() bool {
	return c.EnableSIPOutboundAllowlist != nil && *c.EnableSIPOutboundAllowlist
}

// parseAllowlistEntry splits an allowlist line into its phone number and
// optional owner name. The name starts at the first letter or '#'.
func parseAllowlistEntry(line string) (number, name string) {
	idx := strings.IndexFunc(line, func(r rune) bool {
		return r == '#' || unicode.IsLetter(r)
	})
	if idx < 0 {
		return strings.TrimSpace(line), ""
	}
	return strings.TrimSpace(line[:idx]), strings.TrimSpace(strings.TrimPrefix(line[idx:], "#"))
}

// isNumberInAllowlist reports whether number (already normalized to E.164) is
// permitted by the outbound allowlist. Entries are split on newline, may carry
// an optional owner name (see parseAllowlistEntry), and are normalized before
// comparison. An empty allowlist blocks all numbers (fail-closed).
func (c *configuration) isNumberInAllowlist(number string) bool {
	for _, line := range strings.Split(c.SIPOutboundAllowlist, "\n") {
		entry, _ := parseAllowlistEntry(line)
		if entry == "" {
			continue
		}
		if n, err := c.normalizePhoneNumber(entry); err == nil && n == number {
			return true
		}
	}
	return false
}

// normalizePhoneNumber normalizes raw using the trunk's country code and
// extension settings.
func (c *configuration) normalizePhoneNumber(raw string) (string, error) {
	return normalizePhoneNumber(raw, c.SIPTrunkDefaultCountryCode, c.SIPTrunkExtensionMaxDigits)
}

// outboundAllowedTeams parses LiveKitSIPOutboundAllowedTeams (semicolon/comma
// separated) and returns a lowercase set of team URL-names. An empty slice
// means no restriction (all users may dial).
func (c *configuration) outboundAllowedTeams() []string {
	if c.LiveKitSIPOutboundAllowedTeams == "" {
		return nil
	}
	raw := strings.FieldsFunc(c.LiveKitSIPOutboundAllowedTeams, func(r rune) bool {
		return r == ';' || r == ','
	})
	names := make([]string, 0, len(raw))
	for _, name := range raw {
		if t := strings.ToLower(strings.TrimSpace(name)); t != "" {
			names = append(names, t)
		}
	}
	return names
}

// isUserInAllowedTeams returns true when the user is a member of at least one
// team in the allowed list. It returns true unconditionally when the list is
// empty (no restriction configured). Unknown team names are logged and skipped.
func (p *Plugin) isUserInAllowedTeams(userID string, allowedNames []string) bool {
	if len(allowedNames) == 0 {
		return true
	}
	allowed := make(map[string]bool, len(allowedNames))
	for _, n := range allowedNames {
		allowed[n] = true
	}
	teams, appErr := p.API.GetTeamsForUser(userID)
	if appErr != nil {
		p.LogError("isUserInAllowedTeams: failed to get teams", "userID", userID, "err", appErr.Error())
		return false
	}
	for _, team := range teams {
		if allowed[team.Name] {
			return true
		}
	}
	return false
}

func (p *Plugin) isSingleHandler() bool {
	cfg := p.API.GetConfig()
	pluginCfg := p.getConfiguration()

	if cfg == nil || pluginCfg == nil || p.licenseChecker == nil {
		return false
	}

	return !p.isHA()
}

func (p *Plugin) isHA() bool {
	cfg := p.API.GetConfig()

	if cfg == nil {
		return false
	}

	return cfg.ClusterSettings.Enable != nil && *cfg.ClusterSettings.Enable
}
