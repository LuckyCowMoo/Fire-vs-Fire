ObjC.import('Cocoa');
ObjC.import('Foundation');

function shQuote(str) {
  return "'" + String(str).replace(/'/g, "'\\''") + "'";
}

function run(argv) {
  var installScript = (argv && argv.length > 0) ? ObjC.unwrap(argv[0]) : '';
  if (!installScript) {
    return 1;
  }

  var fm = $.NSFileManager.defaultManager;
  if (!fm.fileExistsAtPath(installScript)) {
    return 1;
  }

  var pidTag = String($.NSProcessInfo.processInfo.processIdentifier);
  var logFile = '/tmp/fvf_macos_install_' + pidTag + '.log';
  var statusFile = '/tmp/fvf_macos_install_' + pidTag + '.status';
  var pidFile = '/tmp/fvf_macos_install_' + pidTag + '.pid';
  fm.createFileAtPathContentsAttributes(logFile, $.NSData.data, null);

  var bashCmd =
    'FVF_GUI_MODE=1 PYTHONUNBUFFERED=1 bash ' + shQuote(installScript) +
    ' >' + shQuote(logFile) + ' 2>&1 & ' +
    'CHILD=$!; echo $CHILD >' + shQuote(pidFile) + '; ' +
    'wait $CHILD; EC=$?; echo $EC >' + shQuote(statusFile + '.tmp') +
    ' && mv ' + shQuote(statusFile + '.tmp') + ' ' + shQuote(statusFile);

  var task = $.NSTask.alloc.init;
  task.setLaunchPath('/bin/bash');
  task.setArguments($(['-c', bashCmd]));
  task.launch;

  var app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyRegular);
  try {
    app.setAppearance($.NSAppearance.appearanceNamed($.NSAppearanceNameDarkAqua));
  } catch (e) {}

  var bgColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(25 / 255, 21 / 255, 20 / 255, 1.0);
  var surfaceColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(35 / 255, 30 / 255, 28 / 255, 1.0);
  var textColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(244 / 255, 236 / 255, 232 / 255, 1.0);
  var mutedColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(165 / 255, 152 / 255, 145 / 255, 1.0);
  var accentColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(255 / 255, 120 / 255, 64 / 255, 1.0);
  var greenColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(52 / 255, 211 / 255, 153 / 255, 1.0);
  var errorColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(248 / 255, 113 / 255, 113 / 255, 1.0);

  var baseWidth = 520;
  var compactHeight = 236;
  var expandedHeight = 426;

  var screenFrame = $.NSScreen.mainScreen ? $.NSScreen.mainScreen.visibleFrame : $.NSMakeRect(0, 0, 1280, 800);
  var winX = screenFrame.origin.x + Math.round((screenFrame.size.width - baseWidth) / 2);
  var winY = screenFrame.origin.y + Math.round((screenFrame.size.height - compactHeight) / 2);

  var styleMask =
    $.NSWindowStyleMaskTitled |
    $.NSWindowStyleMaskClosable |
    $.NSWindowStyleMaskMiniaturizable;

  var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(winX, winY, baseWidth, compactHeight),
    styleMask,
    $.NSBackingStoreBuffered,
    false
  );
  win.setTitle('Fire vs Fire — Setup');
  win.setBackgroundColor(bgColor);
  try {
    win.setAppearance($.NSAppearance.appearanceNamed($.NSAppearanceNameDarkAqua));
  } catch (e) {}

  var contentView = win.contentView;

  function makeLabel(text, x, y, w, h, fontSize, bold, color, alignRight) {
    var tf = $.NSTextField.alloc.initWithFrame($.NSMakeRect(x, y, w, h));
    tf.setStringValue(text);
    tf.setBezeled(false);
    tf.setDrawsBackground(false);
    tf.setEditable(false);
    tf.setSelectable(false);
    tf.setTextColor(color);
    tf.setFont(bold ? $.NSFont.boldSystemFontOfSize(fontSize) : $.NSFont.systemFontOfSize(fontSize));
    if (alignRight) tf.setAlignment($.NSTextAlignmentRight);
    return tf;
  }

  // Card box background
  var card = $.NSBox.alloc.initWithFrame($.NSMakeRect(16, 56, baseWidth - 32, 164));
  card.setBoxType($.NSBoxCustom);
  card.setCornerRadius(10);
  card.setBorderWidth(1);
  card.setBorderColor($.NSColor.colorWithSRGBRedGreenBlueAlpha(72 / 255, 54 / 255, 46 / 255, 1.0));
  card.setFillColor(surfaceColor);
  card.setTitlePosition($.NSNoTitle);
  contentView.addSubview(card);

  var titleLbl = makeLabel('Fire vs Fire Setup', 34, 186, 452, 24, 15, true, textColor, false);
  var stageLbl = makeLabel('Starting installer...', 34, 154, 452, 20, 12.5, true, $.NSColor.colorWithSRGBRedGreenBlueAlpha(254 / 255, 215 / 255, 170 / 255, 1.0), false);
  var subLbl = makeLabel('', 34, 132, 452, 18, 11, false, mutedColor, false);
  var pctLbl = makeLabel('2%', 34, 72, 80, 18, 11.5, true, textColor, false);
  var etaLbl = makeLabel('Estimating time remaining...', 120, 72, 366, 18, 11.5, false, mutedColor, true);

  var progressBar = $.NSProgressIndicator.alloc.initWithFrame($.NSMakeRect(34, 100, 452, 18));
  progressBar.setIndeterminate(false);
  progressBar.setMinValue(0.0);
  progressBar.setMaxValue(100.0);
  progressBar.setDoubleValue(2.0);
  try {
    progressBar.setControlTint($.NSDefaultControlTint);
  } catch (e) {}

  contentView.addSubview(titleLbl);
  contentView.addSubview(stageLbl);
  contentView.addSubview(subLbl);
  contentView.addSubview(progressBar);
  contentView.addSubview(pctLbl);
  contentView.addSubview(etaLbl);

  var detailsBtn = $.NSButton.alloc.initWithFrame($.NSMakeRect(16, 16, 180, 28));
  detailsBtn.setTitle('Show technical details');
  detailsBtn.setBezelStyle($.NSBezelStyleRounded);

  var actionBtn = $.NSButton.alloc.initWithFrame($.NSMakeRect(baseWidth - 116, 16, 100, 28));
  actionBtn.setTitle('Cancel');
  actionBtn.setBezelStyle($.NSBezelStyleRounded);

  var scrollView = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(16, 56, baseWidth - 32, 174));
  scrollView.setHasVerticalScroller(true);
  scrollView.setBorderType($.NSBezelBorder);
  scrollView.setHidden(true);

  var logTextView = $.NSTextView.alloc.initWithFrame($.NSMakeRect(0, 0, baseWidth - 52, 174));
  logTextView.setEditable(false);
  logTextView.setDrawsBackground(true);
  logTextView.setBackgroundColor($.NSColor.colorWithSRGBRedGreenBlueAlpha(18 / 255, 14 / 255, 13 / 255, 1.0));
  logTextView.setTextColor(mutedColor);
  try {
    logTextView.setFont($.NSFont.userFixedPitchFontOfSize(10.5));
  } catch (e) {}
  scrollView.setDocumentView(logTextView);

  contentView.addSubview(detailsBtn);
  contentView.addSubview(actionBtn);
  contentView.addSubview(scrollView);

  // State machine for smooth progress & ETA
  var state = {
    byteOffset: 0,
    remainder: '',
    displayPct: 2.0,
    stageFloorPct: 2.0,
    stageCeilingPct: 12.0,
    installStartMs: Date.now(),
    stageStartMs: Date.now(),
    pipMB: 0.0,
    stagePipSteps: 0,
    smoothedRate: 0.0,
    lastEtaSec: -1,
    finished: false,
    exitCode: 0,
    cancelled: false,
    expanded: false,
    timer: null
  };

  function setExpanded(expand) {
    if (state.expanded === expand) return;
    state.expanded = expand;
    var frame = win.frame;
    var delta = expand ? (expandedHeight - compactHeight) : (compactHeight - expandedHeight);
    var newFrame = $.NSMakeRect(
      frame.origin.x,
      frame.origin.y - delta,
      frame.size.width,
      frame.size.height + delta
    );
    scrollView.setHidden(!expand);
    detailsBtn.setTitle(expand ? 'Hide technical details' : 'Show technical details');
    win.setFrameDisplayAnimate(newFrame, true, true);
    var topShift = expand ? (expandedHeight - compactHeight) : 0;
    card.setFrame($.NSMakeRect(16, 56 + topShift, baseWidth - 32, 164));
    titleLbl.setFrame($.NSMakeRect(34, 186 + topShift, 452, 24));
    stageLbl.setFrame($.NSMakeRect(34, 154 + topShift, 452, 20));
    subLbl.setFrame($.NSMakeRect(34, 132 + topShift, 452, 18));
    progressBar.setFrame($.NSMakeRect(34, 100 + topShift, 452, 18));
    pctLbl.setFrame($.NSMakeRect(34, 72 + topShift, 80, 18));
    etaLbl.setFrame($.NSMakeRect(120, 72 + topShift, 366, 18));
    if (expand) {
      scrollView.setFrame($.NSMakeRect(16, 56, baseWidth - 32, 174));
    }
  }

  function formatEta(secs) {
    if (secs <= 12) return 'Less than 15 seconds remaining...';
    var rounded = Math.ceil(secs / 5) * 5;
    var m = Math.floor(rounded / 60);
    var s = rounded % 60;
    return m >= 1 ? ('About ' + m + 'm ' + s + 's remaining') : ('About ' + s + 's remaining');
  }

  function appendLogLines(lines) {
    if (!lines.length) return;
    var chunk = lines.join('\n') + '\n';
    var storage = logTextView.textStorage;
    var endLoc = storage.length;
    logTextView.setEditable(true);
    logTextView.replaceCharactersInRangeWithString($.NSMakeRange(endLoc, 0), chunk);
    logTextView.setEditable(false);
    logTextView.scrollRangeToVisible($.NSMakeRange(storage.length, 0));
  }

  function requestCancelInstall() {
    if (state.finished) {
      cleanupTempAndTerminateChild();
      app.stop(null);
      win.orderOut(null);
      return true;
    }
    var alert = $.NSAlert.alloc.init;
    alert.setMessageText('Cancel Fire vs Fire Setup?');
    alert.setInformativeText('Installation is still running. Stopping now may leave setup incomplete.');
    alert.addButtonWithTitle('Continue Setup');
    alert.addButtonWithTitle('Stop Installation');
    var resp = alert.runModal;
    if (resp === $.NSAlertSecondButtonReturn) {
      state.cancelled = true;
      state.exitCode = 1;
      cleanupTempAndTerminateChild();
      app.stop(null);
      win.orderOut(null);
      return true;
    }
    return false;
  }

  function cleanupTempAndTerminateChild() {
    if (!state.finished) {
      try {
        if (fm.fileExistsAtPath(pidFile)) {
          var pidStr = ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(pidFile, $.NSUTF8StringEncoding, null)).trim();
          var childPid = parseInt(pidStr, 10);
          if (childPid > 0) {
            var killer = $.NSTask.alloc.init;
            killer.setLaunchPath('/bin/bash');
            killer.setArguments($(['-c', 'pkill -TERM -P ' + childPid + ' 2>/dev/null || true; kill -TERM ' + childPid + ' 2>/dev/null || true']));
            killer.launch;
          }
        }
      } catch (e) {}
      try { task.terminate; } catch (e) {}
    }
    try { fm.removeItemAtPathError(logFile, null); } catch (e) {}
    try { fm.removeItemAtPathError(statusFile, null); } catch (e) {}
    try { fm.removeItemAtPathError(pidFile, null); } catch (e) {}
  }

  function processNewLogText() {
    var data = $.NSData.dataWithContentsOfFile(logFile);
    if (!data) return;
    var len = data.length;
    if (len <= state.byteOffset) return;
    var subData = data.subdataWithRange($.NSMakeRange(state.byteOffset, len - state.byteOffset));
    state.byteOffset = len;
    var chunkStr = $.NSString.alloc.initWithDataEncoding(subData, $.NSUTF8StringEncoding);
    if (!chunkStr) return;
    var text = state.remainder + ObjC.unwrap(chunkStr);
    var parts = text.split(/\r?\n/);
    state.remainder = parts.pop();

    var logBatch = [];
    for (var i = 0; i < parts.length; i++) {
      var line = parts[i];
      var m = line.match(/^\[::FVF_STAGE::\](\d+)\|(-?\d+)\|(.+)$/);
      if (m) {
        var nextPct = parseFloat(m[1]);
        var ceilPct = parseFloat(m[2]);
        var lbl = m[3].trim();
        if (nextPct > state.stageFloorPct) state.stageFloorPct = nextPct;
        if (nextPct > state.displayPct) state.displayPct = nextPct;
        state.stageCeilingPct = ceilPct > nextPct ? ceilPct : Math.min(99.0, nextPct + 5.0);
        state.stageStartMs = Date.now();
        state.stagePipSteps = 0;
        stageLbl.setStringValue(lbl);
        continue;
      }
      if (line.length > 0) {
        logBatch.push(line);
        var dl = line.match(/Downloading\s+\S+.*\(([0-9]+(?:\.[0-9]+)?)\s*(GB|MB|kB)\)/);
        if (dl) {
          var val = parseFloat(dl[1]);
          var unit = dl[2];
          var mb = unit === 'GB' ? val * 1024 : (unit === 'MB' ? val : val / 1024);
          state.pipMB += mb;
          state.stagePipSteps += 1;
          if (state.pipMB >= 1024) {
            subLbl.setStringValue('Downloading AI runtime components (' + (state.pipMB / 1024).toFixed(2) + ' GB queued)...');
          } else if (state.pipMB >= 1) {
            subLbl.setStringValue('Downloading AI runtime components (' + Math.round(state.pipMB) + ' MB queued)...');
          }
        } else if (line.indexOf('Installing collected packages:') !== -1) {
          state.stagePipSteps += 4;
          var span = state.stageCeilingPct - state.stageFloorPct;
          var tMin = state.stageFloorPct + span * 0.78;
          if (tMin > state.displayPct) state.displayPct = tMin;
          subLbl.setStringValue('Unpacking and configuring installed components...');
        } else if (line.indexOf('Collecting ') !== -1) {
          state.stagePipSteps += 1;
        }
      }
    }
    appendLogLines(logBatch);
  }

  ObjC.registerSubclass({
    name: 'FVFMacInstallerCtrl',
    methods: {
      'onTick:': {
        types: ['void', ['id']],
        implementation: function () {
          processNewLogText();
          if (state.finished) return;

          var now = Date.now();
          var totalElapsed = (now - state.installStartMs) / 1000.0;
          var stageElapsed = (now - state.stageStartMs) / 1000.0;
          var span = Math.max(0.0, (state.stageCeilingPct - 1.2) - state.stageFloorPct);
          if (span > 0.5) {
            var expectedSec = span >= 20 ? 60.0 : (span >= 10 ? 30.0 : 10.0);
            var timeFrac = 1.0 - Math.exp(-stageElapsed / expectedSec);
            var pipBoost = Math.min(0.85, state.stagePipSteps * 0.04);
            var combined = Math.min(0.95, timeFrac * 0.65 + pipBoost * 0.35);
            var targetPct = state.stageFloorPct + span * combined;
            if (targetPct > state.displayPct) {
              state.displayPct += (targetPct - state.displayPct) * 0.35;
            }
          }

          var pctInt = Math.min(99, Math.floor(state.displayPct));
          progressBar.setDoubleValue(state.displayPct);
          pctLbl.setStringValue(pctInt + '%');

          if (totalElapsed >= 4.0 && state.displayPct >= 5.0) {
            var rate = state.displayPct / totalElapsed;
            state.smoothedRate = state.smoothedRate <= 0 ? rate : (state.smoothedRate * 0.85 + rate * 0.15);
            if (state.smoothedRate > 0.0005) {
              var rem = Math.max(0.0, 100.0 - state.displayPct);
              var rawEta = rem / state.smoothedRate;
              state.lastEtaSec = state.lastEtaSec < 0 ? rawEta : (state.lastEtaSec * 0.8 + rawEta * 0.2);
              etaLbl.setStringValue(formatEta(state.lastEtaSec));
            }
          }

          if (fm.fileExistsAtPath(statusFile)) {
            processNewLogText();
            var ecStr = ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(statusFile, $.NSUTF8StringEncoding, null));
            state.exitCode = parseInt(String(ecStr || '1').trim(), 10);
            if (isNaN(state.exitCode)) state.exitCode = 1;
            state.finished = true;
            if (state.timer) state.timer.invalidate;

            if (state.exitCode === 0) {
              state.displayPct = 100.0;
              progressBar.setDoubleValue(100.0);
              pctLbl.setStringValue('100%');
              stageLbl.setStringValue('Fire vs Fire is ready!');
              stageLbl.setTextColor(greenColor);
              subLbl.setStringValue('You can close this window and return to your browser.');
              etaLbl.setStringValue('Completed');
              actionBtn.setTitle('Done');
              actionBtn.setKeyEquivalent('\r');
            } else {
              stageLbl.setStringValue('Setup ran into a problem');
              stageLbl.setTextColor(errorColor);
              subLbl.setStringValue('Check the details below (an internet connection is required).');
              etaLbl.setStringValue('Exit code ' + state.exitCode);
              actionBtn.setTitle('Close');
              setExpanded(true);
            }
          }
        }
      },
      'onToggleDetails:': {
        types: ['void', ['id']],
        implementation: function () {
          setExpanded(!state.expanded);
        }
      },
      'onActionBtn:': {
        types: ['void', ['id']],
        implementation: function () {
          requestCancelInstall();
        }
      },
      'windowShouldClose:': {
        types: ['bool', ['id']],
        implementation: function () {
          return requestCancelInstall();
        }
      }
    }
  });

  var ctrl = $.FVFMacInstallerCtrl.alloc.init;
  detailsBtn.setTarget(ctrl);
  detailsBtn.setAction('onToggleDetails:');
  actionBtn.setTarget(ctrl);
  actionBtn.setAction('onActionBtn:');
  win.setDelegate(ctrl);

  state.timer = $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
    0.25,
    ctrl,
    'onTick:',
    null,
    true
  );

  win.makeKeyAndOrderFront(null);
  app.activateIgnoringOtherApps(true);
  app.run;
  cleanupTempAndTerminateChild();
  return state.exitCode;
}
