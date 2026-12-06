// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import "crypto/fips140"

// fipsEnabled is a variable so tests can simulate FIPS mode, which is
// otherwise fixed for the life of the process.
var fipsEnabled = fips140.Enabled

// errFIPSRecordingsUnavailable is returned when a recording, transcription or
// live captions job is requested on a server running in FIPS mode. The job
// images aren't FIPS compliant, so these features are always off there.
const errFIPSRecordingsUnavailable = "Recordings, transcriptions and live captions are not available in FIPS mode"
