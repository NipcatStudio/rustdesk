import 'package:flutter/gestures.dart' show PointerScrollEvent;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_hbb/consts.dart';
import 'package:flutter_hbb/desktop/widgets/remote_display_tabs.dart';
import 'package:flutter_hbb/desktop/widgets/tabbar_widget.dart';
import 'package:flutter_hbb/generated_bridge.dart';
import 'package:flutter_hbb/main.dart' show kWindowId;
import 'package:flutter_hbb/models/model.dart';
import 'package:flutter_hbb/models/platform_model.dart';
import 'package:flutter_hbb/models/state_model.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:visibility_detector/visibility_detector.dart';

Widget _app(Widget child) => MaterialApp(
      theme: ThemeData(extensions: const [TabbarTheme.light]),
      home: Scaffold(body: child),
    );

RemoteDisplayTabs _tabs(PeerInfo peer, int count,
        {String? all = 'All monitors', ValueChanged<int>? select}) =>
    RemoteDisplayTabs(
      displayCount: count,
      selected: peer.currentDisplayListenable,
      displayLabel: (i) => 'Monitor ${i + 1}',
      allDisplaysLabel: all,
      onSelected: select ?? (i) => peer.currentDisplay = i,
    );

Finder _selected() => find.byWidgetPredicate((widget) =>
    widget is Semantics &&
    widget.properties.selected == true &&
    widget.properties.button == true);

void main() {
  testWidgets('only multi-screen sessions show monitor buttons',
      (tester) async {
    final peer = PeerInfo();
    final clicks = <int>[];
    Future<void> update(int count, {String? all = 'All monitors'}) async {
      await tester.pumpWidget(_app(Align(
          alignment: Alignment.topLeft,
          child: _tabs(peer, count, all: all, select: (i) {
            clicks.add(i);
            peer.currentDisplay = i;
          }))));
      await tester.pumpAndSettle();
    }

    await update(0);
    expect(find.byTooltip('Monitor 1'), findsNothing);
    await update(1);
    expect(find.byTooltip('Monitor 1'), findsNothing);
    await update(3, all: null);
    expect(find.byTooltip('All monitors'), findsNothing);
    await tester.tap(find.byTooltip('Monitor 2'));
    await tester.pumpAndSettle();
    expect(clicks, [1]);
    expect(_label(tester), 'Monitor 2');
    await tester.tap(find.byTooltip('Monitor 2'));
    expect(clicks, [1]);
    await update(3);
    await tester.tap(find.byTooltip('All monitors'));
    await tester.pumpAndSettle();
    expect(clicks, [1, kAllDisplayValue]);
    expect(_label(tester), 'All monitors');

    peer.currentDisplay = 0;
    await update(1);
    expect(find.byTooltip('Monitor 1'), findsNothing);
    await update(2);
    expect(find.byTooltip('Monitor 3'), findsNothing);
    expect(_label(tester), 'Monitor 1');
  });

  testWidgets('monitor group scrolls, follows selection and accepts keyboard',
      (tester) async {
    final peer = PeerInfo();
    await tester.pumpWidget(
        _app(Align(alignment: Alignment.topLeft, child: _tabs(peer, 10))));
    await tester.pumpAndSettle();
    final last = find.byTooltip('Monitor 10');
    expect(last.hitTestable(), findsNothing);
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(_label(tester), 'Monitor 2');

    peer.currentDisplay = 9;
    await tester.pumpAndSettle();
    expect(last.hitTestable(), findsOneWidget);
    expect(find.byTooltip('Monitor 1').hitTestable(), findsNothing);
    final scroll = find.byType(Scrollable);
    await tester.sendEventToBinding(PointerScrollEvent(
      position: tester.getCenter(scroll),
      scrollDelta: const Offset(1000, 0),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('All monitors').hitTestable());
    await tester.pumpAndSettle();
    expect(_label(tester), 'All monitors');
  });

  testWidgets('inline monitors do not move the viewport or window actions',
      (tester) async {
    platformFFI.setBindingForTesting(_TabBinding());
    final oldWindowId = kWindowId;
    kWindowId = 1;
    const channel = MethodChannel('mixin.one/flutter_multi_window');
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        channel, (_) async => stateGlobal.isMaximized.value);
    final previousInterval =
        VisibilityDetectorController.instance.updateInterval;
    VisibilityDetectorController.instance.updateInterval = Duration.zero;
    addTearDown(() {
      kWindowId = oldWindowId;
      tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
      VisibilityDetectorController.instance.updateInterval = previousInterval;
      stateGlobal.setFullscreen(false, procWnd: false);
      stateGlobal.setMaximized(false);
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    const viewportKey = ValueKey('viewport');
    const controlsKey = ValueKey('window-actions');
    final peer = PeerInfo();
    final otherPeer = PeerInfo()..currentDisplay = 1;
    final controller =
        DesktopTabController(tabType: DesktopTabType.remoteScreen);
    Offset? localPointer;
    final page = SizedBox.expand(
      key: viewportKey,
      child: Listener(
        behavior: HitTestBehavior.opaque,
        onPointerDown: (e) => localPointer = e.localPosition,
      ),
    );
    controller.state.value.tabs.add(TabInfo(
      key: 'device',
      label: 'Peer A',
      page: page,
    ));
    Widget desktop(bool withMonitors) => _app(Padding(
          padding: EdgeInsets.fromLTRB(
            CanvasModel.leftToEdge,
            CanvasModel.topToEdge - stateGlobal.tabBarHeight,
            CanvasModel.rightToEdge,
            CanvasModel.bottomToEdge,
          ),
          child: DesktopTab(
            controller: controller,
            showLogo: false,
            showMinimize: false,
            showMaximize: false,
            showClose: false,
            tail: const SizedBox(key: controlsKey, width: 44, height: 24),
            selectedTabAccessory: withMonitors
                ? (tabPage) => identical(tabPage, page)
                    ? _tabs(peer, 10)
                    : _tabs(otherPeer, 2)
                : null,
          ),
        ));

    for (final (logicalSize, dpr, maximized) in [
      (const Size(400, 320), 1.0, false),
      (const Size(1280, 720), 1.5, true),
    ]) {
      stateGlobal.setMaximized(maximized);
      tester.view.devicePixelRatio = dpr;
      tester.view.physicalSize = logicalSize * dpr;
      await tester.pumpWidget(desktop(false));
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();
      final viewport = find.byKey(viewportKey);
      final stockViewport = tester.getRect(viewport);
      final stockControls = tester.getRect(find.byKey(controlsKey));
      expect(stockViewport.top, CanvasModel.topToEdge);
      expect(
          stockViewport.bottom, logicalSize.height - CanvasModel.bottomToEdge);
      await tester.pumpWidget(desktop(true));
      await tester.pumpAndSettle();
      expect(tester.getRect(viewport), stockViewport);
      expect(tester.getRect(find.byKey(controlsKey)), stockControls);
      expect(tester.getRect(find.byTooltip('Monitor 1')).bottom,
          lessThanOrEqualTo(stockViewport.top));
      await tester.tapAt(stockViewport.bottomLeft + const Offset(5, -1));
      expect(localPointer, Offset(5, stockViewport.height - 1));
    }
    stateGlobal.setFullscreen(true, procWnd: false);
    await tester.pumpWidget(desktop(true));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Monitor 1'), findsNothing);
    expect(find.byKey(controlsKey), findsNothing);
    expect(tester.getRect(find.byKey(viewportKey)),
        const Rect.fromLTWH(0, 0, 1280, 720));

    stateGlobal.setFullscreen(false, procWnd: false);
    controller.state.update((state) {
      state!.tabs.add(TabInfo(
        key: 'other-device',
        label: 'Peer B',
        page: const SizedBox.expand(),
      ));
      state.selected = 1;
    });
    await tester.pumpWidget(desktop(true));
    await tester.pumpAndSettle();
    expect(find.byType(RemoteDisplayTabs), findsOneWidget);
    expect(find.byTooltip('Monitor 10'), findsNothing);
    expect(_label(tester), 'Monitor 2');
    expect(peer.currentDisplay, 0);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}

class _TabBinding extends Fake implements RustdeskImpl {
  @override
  bool isIncomingOnly({dynamic hint}) => false;
}

String? _label(WidgetTester tester) =>
    tester.widget<Semantics>(_selected()).properties.label;
