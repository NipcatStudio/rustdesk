import 'dart:async';

class RemoteMouseCapture {
  RemoteMouseCapture({required this.acquire, required this.release});

  final Future<bool> Function(bool Function() isCurrent) acquire;
  final void Function() release;
  static const _leaseDuration = Duration(milliseconds: 750);
  static const _armDuration = Duration(seconds: 4);

  int _token = 0;
  int _state = 0;
  int _generation = 0;
  Timer? _lease;
  Timer? _arm;
  bool _pointerDown = false;
  bool _acquiring = false;
  bool _locked = false;
  bool _sawReleased = false;
  bool _requireRemoteRelease = false;

  bool get locked => _locked;

  void watch(int token) {
    suspend();
    _token = token;
    if (token == 0) {
      _sawReleased = false;
      _requireRemoteRelease = false;
    }
  }

  bool mouseDown() {
    // A click can reach PIE before the first Released heartbeat, or after PIE
    // already entered Captured via Alt+P / Play button once Released has been
    // seen in this session. Never arm an unsolicited Captured on initial
    // connect or re-arm a local Ctrl+Alt / blur exit before remote release.
    if (_token == 0 ||
        (_state == 2 && !_sawReleased) ||
        _requireRemoteRelease ||
        _locked ||
        _acquiring) {
      return false;
    }
    _pointerDown = true;
    _arm?.cancel();
    _arm = Timer(_armDuration, () => _arm = null);
    return true;
  }

  void mouseUp() {
    _pointerDown = false;
    _maybeAcquire();
  }

  void observe(int token, int state) {
    if (token == 0 || token != _token || state < 0 || state > 2) return;
    // Unknown is not evidence of release or continued capture. Retain a lock
    // through a brief ambiguous sample, but do not renew its lease.
    if (state == 0 && (_acquiring || _locked)) return;
    if (state == 1) {
      if (_acquiring || _locked) suspend();
      _sawReleased = true;
      _requireRemoteRelease = false;
    }
    _lease?.cancel();
    _lease = Timer(_leaseDuration, suspend);
    _state = state;
    _maybeAcquire();
  }

  void suspend({bool alreadyReleased = false}) {
    ++_generation;
    _requireRemoteRelease |= _locked || _acquiring || _state == 2;
    _state = 0;
    _lease?.cancel();
    _lease = null;
    _arm?.cancel();
    _arm = null;
    _pointerDown = false;
    final wasEngaged = _acquiring || _locked;
    _acquiring = false;
    _locked = false;
    if (wasEngaged && !alreadyReleased) release();
  }

  Future<void> _maybeAcquire() async {
    if (_state != 2 || _arm == null || _pointerDown || _acquiring || _locked) {
      return;
    }
    _arm?.cancel();
    _arm = null;
    _acquiring = true;
    final generation = ++_generation;
    bool isCurrent() => _generation == generation && _acquiring;
    try {
      final acquired = await acquire(isCurrent);
      if (isCurrent()) _locked = acquired;
    } finally {
      if (isCurrent()) _acquiring = false;
    }
  }
}
