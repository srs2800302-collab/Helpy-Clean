String compactTime(int at) {
  final value = DateTime.fromMillisecondsSinceEpoch(at * 1000).toLocal();
  return '${value.day.toString().padLeft(2, '0')}.${value.month.toString().padLeft(2, '0')}/${value.hour}:${value.minute.toString().padLeft(2, '0')}';
}
