import { useEffect, useState } from 'react';
import { ACTIVITY_KEY, ACTIVITY_LIMIT, readActivity, type ActivityEntry } from '../../services/activity-log';
import { Card } from '../components/Card';

const levels = {info:'信息', warning:'提醒', error:'错误'};

export function ActivitySection() {
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [status, setStatus] = useState('正在读取日志…');
  useEffect(() => {
    let acceptInitial = true;
    const update = (value: unknown) => {
      setEntries(readActivity(value));
      setStatus('');
    };
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes[ACTIVITY_KEY]) return;
      acceptInitial = false;
      update(changes[ACTIVITY_KEY].newValue);
    };
    chrome.storage.onChanged.addListener(changed);
    void chrome.storage.local.get(ACTIVITY_KEY).then(
      stored => { if (acceptInitial) update(stored[ACTIVITY_KEY]); },
      () => { if (acceptInitial) setStatus('无法读取运行日志，请重新打开扩展设置。'); },
    );
    return () => {
      acceptInitial = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, []);

  return <Card title="运行日志" summary={`实时更新 · 本机保留最近 ${ACTIVITY_LIMIT} 条`}>
    {status || !entries.length ? <p className="opt-hint">{status || '暂无运行记录。请在卖家商品编辑页或审核不通过列表点击插件图标。'}</p> :
      <ol className="opt-activity-list">
        {entries.map((entry, index) => <li key={index} className="opt-errorlog__row">
          <time className="opt-errorlog__time">{new Date(entry.at).toLocaleString('zh-CN', {hour12:false})}</time>
          <span className={entry.level === 'info' ? 'opt-errorlog__code' : 'opt-errorlog__count'}>{levels[entry.level]}</span>
          <span className="opt-errorlog__message">{entry.message}</span>
        </li>)}
      </ol>}
  </Card>;
}
