import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_hbb/common.dart' show SessionID;
import 'package:flutter_hbb/generated_bridge.dart';
import 'package:flutter_hbb/models/input_model.dart';
import 'package:flutter_hbb/models/model.dart';
import 'package:flutter_hbb/models/platform_model.dart';
import 'package:flutter_hbb/models/remote_mouse_capture.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uuid/uuid.dart';

void main() {
  testWidgets('compatible peer defaults on before first frame and respects opt-out',
      (tester) async {
    final binding = _CaptureBinding();
    platformFFI.setBindingForTesting(binding);
    FFI readyPeer() {
      final ffi = _TestPeerSession();
      ffi.ffiModel.pi
        ..version = '1.5.3'
        ..platform = 'Windows'
        ..isSet.value = true
        ..platformAdditions = {'remote_mouse_capture_v1': true};
      return ffi;
    }

    final first = readyPeer();
    expect(first.ffiModel.waitForFirstImage.value, isTrue);
    expect(first.inputModel.followRemoteMouseCapture.value, isFalse);
    await first.inputModel.restoreRemoteCapturePreference();
    await tester.pump();
    expect(first.inputModel.followRemoteMouseCapture.value, isTrue);
    expect(binding.watches.last['watch'], '1');
    final watchCount = binding.watches.length;
    // Unchanged display refresh must not rotate token or drop an active watch.
    first.inputModel.refreshRemoteCaptureWatch();
    await tester.pump();
    expect(binding.watches.length, watchCount);
    first.inputModel.stopRemoteCaptureWatch();
    await tester.pump();
    expect(binding.watches.last['watch'], '0');
    expect(binding.saved, '');

    final next = readyPeer();
    await next.inputModel.restoreRemoteCapturePreference();
    await tester.pump();
    expect(next.inputModel.followRemoteMouseCapture.value, isTrue);
    expect(binding.watches.last['watch'], '1');
    next.inputModel.setFollowRemoteMouseCapture(false);
    await tester.pump();
    expect(binding.saved, 'N');
    expect(binding.watches.last['watch'], '0');

    final optedOut = readyPeer();
    await optedOut.inputModel.restoreRemoteCapturePreference();
    await tester.pump();
    expect(optedOut.inputModel.followRemoteMouseCapture.value, isFalse);
  }, skip: !Platform.isWindows);

  testWidgets('capture follows a forwarded click, not an unsolicited status',
      (tester) async {
    var acquisitions = 0;
    var releases = 0;
    final capture = RemoteMouseCapture(
      acquire: (_) async {
        acquisitions++;
        return true;
      },
      release: () => releases++,
    );
    capture.watch(5);
    capture.observe(5, 2);
    capture.mouseDown();
    capture.mouseUp();
    await tester.pump();
    expect(acquisitions, 0);

    capture.observe(5, 1);
    capture.mouseDown();
    capture.observe(5, 0);
    capture.observe(4, 2);
    capture.observe(5, 2);
    expect(acquisitions, 0);
    capture.mouseUp();
    await tester.pump();
    expect(capture.locked, isTrue);
    expect(acquisitions, 1);

    capture.observe(5, 1);
    expect(capture.locked, isFalse);
    expect(releases, 1);

    // After Released has been observed, PIE entering Captured via Alt+P or Play
    // still allows a subsequent user click inside the viewport to acquire lock.
    capture.observe(5, 2);
    expect(capture.locked, isFalse);
    expect(capture.mouseDown(), isTrue);
    capture.mouseUp();
    await tester.pump();
    expect(capture.locked, isTrue);
    expect(acquisitions, 2);

    capture.observe(5, 1);
    expect(capture.locked, isFalse);
    expect(releases, 2);
    capture.watch(0);
  });

  testWidgets('first click can precede the initial Released heartbeat',
      (tester) async {
    var releases = 0;
    final capture = RemoteMouseCapture(
      acquire: (_) async => true,
      release: () => releases++,
    );
    capture.watch(11);
    expect(capture.mouseDown(), isTrue);
    // UE can capture on down, even before the first status arrives.
    capture.observe(11, 2);
    await tester.pump();
    expect(capture.locked, isFalse);
    capture.mouseUp();
    await tester.pump();
    expect(capture.locked, isTrue);

    await tester.pump(const Duration(milliseconds: 200));
    capture.observe(11, 0);
    expect(capture.locked, isTrue);
    await tester.pump(const Duration(milliseconds: 551));
    expect(capture.locked, isFalse);
    expect(releases, 1);

    // A fresh same-host token must not undo the local release latch.
    capture.watch(12);
    expect(capture.mouseDown(), isFalse);
    capture.observe(12, 1);
    expect(capture.mouseDown(), isTrue);
    capture.watch(0);
  });

  testWidgets('timeout and local exit release without auto-relocking',
      (tester) async {
    var releases = 0;
    var acquisitions = 0;
    final capture = RemoteMouseCapture(
      acquire: (_) async {
        acquisitions++;
        return true;
      },
      release: () => releases++,
    );
    capture.watch(7);
    void clickToCapture() {
      capture.observe(7, 1);
      capture.mouseDown();
      capture.mouseUp();
      capture.observe(7, 2);
    }

    clickToCapture();
    await tester.pump();
    expect(capture.locked, isTrue);
    await tester.pump(const Duration(milliseconds: 751));
    expect(capture.locked, isFalse);
    expect(releases, 1);
    capture.observe(7, 2);
    await tester.pump();
    expect(acquisitions, 1);

    clickToCapture();
    await tester.pump();
    expect(capture.locked, isTrue);
    capture.suspend();
    capture.observe(7, 2);
    capture.mouseDown();
    capture.mouseUp();
    await tester.pump();
    expect(capture.locked, isFalse);
    expect(acquisitions, 2);
    expect(releases, 2);
    capture.watch(0);
  });

  testWidgets('stale asynchronous Win32 lock cannot survive a display change',
      (tester) async {
    final ready = Completer<void>();
    var clipped = false;
    final capture = RemoteMouseCapture(
      acquire: (isCurrent) async {
        await ready.future;
        if (isCurrent()) clipped = true;
        return clipped;
      },
      release: () => clipped = false,
    );
    capture.watch(7);
    capture.observe(7, 1);
    capture.mouseDown();
    capture.mouseUp();
    capture.observe(7, 2);
    capture.watch(8);
    ready.complete();
    capture.observe(7, 2);
    await tester.pump();
    expect(clipped, isFalse);
    expect(capture.locked, isFalse);
    capture.watch(0);
  });
}

class _TestPeerSession extends Fake implements FFI {
  @override
  final SessionID sessionId = const Uuid().v4obj();
  @override
  late final ffiModel = FfiModel(WeakReference(this));
  @override
  late final inputModel = InputModel(WeakReference(this));
  @override
  bool get closed => false;
  @override
  ConnType get connType => ConnType.defaultConn;
}

class _CaptureBinding extends Fake implements RustdeskImpl {
  String saved = '';
  final watches = <Map<String, dynamic>>[];

  @override
  int versionToNumber({required String v, dynamic hint}) =>
      v.split('.').fold(0, (n, part) => n * 100 + int.parse(part));

  @override
  Future<String> sessionGetPeerOption(
      {required SessionID sessionId,
      required String name,
      dynamic hint}) async {
    expect(name, 'lunar-follow-remote-mouse-capture');
    return saved;
  }

  @override
  Future<void> sessionPeerOption(
      {required SessionID sessionId,
      required String name,
      required String value,
      dynamic hint}) async {
    expect(name, 'lunar-follow-remote-mouse-capture');
    saved = value;
  }

  @override
  Future<void> sessionSendMouse(
      {required SessionID sessionId, required String msg, dynamic hint}) async {
    final decoded = jsonDecode(msg) as Map<String, dynamic>;
    if (decoded.containsKey('remote_capture_watch')) {
      watches.add(decoded);
    }
  }
}
