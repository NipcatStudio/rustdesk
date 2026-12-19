import 'dart:ui' show PointerDeviceKind;

import 'package:flutter/foundation.dart' show ValueListenable;
import 'package:flutter/material.dart';

import '../../common.dart' show MyTheme;
import '../../consts.dart';
import 'tabbar_widget.dart' show TabbarTheme;

class RemoteDisplayTabs extends StatelessWidget {
  const RemoteDisplayTabs({
    super.key,
    required this.displayCount,
    required this.selected,
    required this.displayLabel,
    required this.allDisplaysLabel,
    required this.onSelected,
  });

  final int displayCount;
  final ValueListenable<int> selected;
  final String Function(int index) displayLabel;
  final String? allDisplaysLabel;
  final ValueChanged<int>? onSelected;

  @override
  Widget build(BuildContext context) {
    if (displayCount < 2) return const SizedBox.shrink();
    return ValueListenableBuilder<int>(
      valueListenable: selected,
      builder: (context, selected, _) => _DisplayTabStrip(
        count: displayCount,
        selected: selected,
        displayLabel: displayLabel,
        allDisplaysLabel: allDisplaysLabel,
        onSelected: onSelected,
      ),
    );
  }
}

class _DisplayTabStrip extends StatefulWidget {
  const _DisplayTabStrip({
    required this.count,
    required this.selected,
    required this.displayLabel,
    required this.allDisplaysLabel,
    required this.onSelected,
  });

  final int count;
  final int selected;
  final String Function(int index) displayLabel;
  final String? allDisplaysLabel;
  final ValueChanged<int>? onSelected;

  @override
  State<_DisplayTabStrip> createState() => _DisplayTabStripState();
}

class _DisplayTabStripState extends State<_DisplayTabStrip> {
  final _selectionKey = GlobalKey();

  @override
  void initState() {
    super.initState();
    _revealSelection();
  }

  @override
  void didUpdateWidget(covariant _DisplayTabStrip oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.selected != oldWidget.selected ||
        widget.count != oldWidget.count ||
        widget.allDisplaysLabel != oldWidget.allDisplaysLabel) {
      _revealSelection();
    }
  }

  void _revealSelection() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final context = _selectionKey.currentContext;
      if (!mounted || context == null) return;
      final item = context.findRenderObject();
      final scroll = Scrollable.maybeOf(context, axis: Axis.horizontal);
      if (item == null ||
          !item.attached ||
          scroll == null ||
          !scroll.position.hasContentDimensions) {
        return;
      }
      // Keep the device tab strip's own offset unchanged.
      scroll.position.ensureVisible(item,
          alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtStart);
      scroll.position.ensureVisible(item,
          alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd);
    });
  }

  @override
  Widget build(BuildContext context) {
    final behavior = ScrollConfiguration.of(context);
    final theme = MyTheme.tabbar(context);
    final all = widget.allDisplaysLabel;
    return SizedBox(
      height: kDesktopRemoteTabBarHeight,
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        VerticalDivider(
            width: 8, indent: 7, endIndent: 7, color: theme.dividerColor),
        Icon(Icons.desktop_windows_outlined,
            size: 14, color: theme.unSelectedTextColor),
        const SizedBox(width: 3),
        ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 148),
          child: Material(
            type: MaterialType.transparency,
            child: NotificationListener<ScrollMetricsNotification>(
              onNotification: (_) {
                _revealSelection();
                return false;
              },
              child: ScrollConfiguration(
                behavior: behavior.copyWith(dragDevices: {
                  ...behavior.dragDevices,
                  PointerDeviceKind.mouse,
                }),
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.only(right: 4),
                  child: Row(children: [
                    for (var i = 0; i < widget.count; i++)
                      _tab(i, '${i + 1}', widget.displayLabel(i), theme),
                    if (all != null) _tab(kAllDisplayValue, null, all, theme),
                  ]),
                ),
              ),
            ),
          ),
        ),
      ]),
    );
  }

  Widget _tab(int index, String? number, String label, TabbarTheme theme) {
    final selected = index == widget.selected;
    final onSelected = widget.onSelected;
    final color =
        selected ? theme.selectedTextColor : theme.unSelectedTextColor;
    const radius = BorderRadius.all(Radius.circular(3));
    return Padding(
      key: ValueKey(index),
      padding: const EdgeInsets.symmetric(horizontal: 1, vertical: 3),
      child: Semantics(
        label: label,
        button: true,
        selected: selected,
        child: Tooltip(
          message: label,
          excludeFromSemantics: true,
          child: Ink(
            decoration: BoxDecoration(
              color: selected ? theme.selectedTabBackgroundColor : null,
              borderRadius: radius,
            ),
            child: InkWell(
              borderRadius: radius,
              hoverColor: theme.hoverColor,
              onTap: onSelected == null || selected
                  ? null
                  : () => onSelected(index),
              child: Container(
                key: selected ? _selectionKey : null,
                alignment: Alignment.center,
                constraints: const BoxConstraints(minWidth: 24),
                padding: const EdgeInsets.symmetric(horizontal: 4),
                decoration: selected
                    ? const BoxDecoration(
                        border:
                            Border(bottom: BorderSide(color: MyTheme.accent)))
                    : null,
                child: ExcludeSemantics(
                  child: number == null
                      ? Icon(Icons.grid_view_rounded, size: 14, color: color)
                      : Text(number, style: TextStyle(color: color)),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
