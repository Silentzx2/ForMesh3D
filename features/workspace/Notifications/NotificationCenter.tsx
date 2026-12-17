'use client';

import React, { useState, useEffect, useRef } from 'react';
import { taskPersistence, ActivityNotification } from '@/services/taskPersistence';
import { useWorkspaceTool, useWorkspaceAssets } from '../store/WorkspaceContext';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { HugeiconsIcon } from '@hugeicons/react';
import { BellIcon as AnimatedBellIcon } from '@/components/ui/AnimatedBellIcon';
import {
  CheckIcon,
  Trash2,
  CheckmarkCircle02Icon,
  AlertCircle,
  DownloadIcon,
  SparklesIcon,
} from '@hugeicons/core-free-icons';

export const NotificationCenter: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState<ActivityNotification[]>([]);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const { navigateToMain } = useWorkspaceTool();
  const { selectAsset, assets } = useWorkspaceAssets();

  const refreshNotifications = () => {
    setNotifications(taskPersistence.loadNotifications());
  };

  useEffect(() => {
    const closeOther = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== 'notifications') setIsOpen(false);
    };
    window.addEventListener('workspace-header-popover-open', closeOther);
    return () => window.removeEventListener('workspace-header-popover-open', closeOther);
  }, []);
  useEffect(() => {
    refreshNotifications();
    const handleUpdate = () => refreshNotifications();
    window.addEventListener('formash_notifications_updated', handleUpdate);
    return () => window.removeEventListener('formash_notifications_updated', handleUpdate);
  }, []);

  // Close dropdown on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  const handleMarkAllAsRead = () => {
    taskPersistence.markAllNotificationsAsRead();
    refreshNotifications();
  };

  const handleClearHistory = () => {
    taskPersistence.clearNotifications();
    refreshNotifications();
  };

  const formatTimestamp = (isoString: string) => {
    try {
      const d = new Date(isoString);
      return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`;
    } catch {
      return '';
    }
  };

  return (
    <div className="relative" ref={dropdownRef}>
      <SimpleTooltip label="Activity & Notifications" side="bottom">
        <button
          id="btn-header-notifications"
          type="button"
          onClick={() => { const nextOpen = !isOpen; if (nextOpen) window.dispatchEvent(new CustomEvent('workspace-header-popover-open', { detail: 'notifications' })); setIsOpen(nextOpen); }}
          className={`relative w-6 h-6 md:w-7 md:h-7 rounded-full border border-transparent md:border-[hsl(var(--border))] bg-transparent md:bg-[hsl(var(--surface-2))] flex items-center justify-center transition-colors cursor-pointer ${
            isOpen
              ? 'bg-[hsl(var(--surface-3))] text-white'
              : 'text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-3))] hover:border-border'
          }`}
          aria-label="Activity Center"
          aria-expanded={isOpen}
        >
          <AnimatedBellIcon size={16} className="w-3 h-3 md:w-4 md:h-4" isAnimated />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[12px] h-3 px-0.5 bg-primary text-black font-black text-[8px] rounded-full flex items-center justify-center leading-none shadow-[0_0_6px_var(--primary)/0.6] animate-pulse">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
      </SimpleTooltip>

      {isOpen && (
        <div
          id="notification-center-dropdown"
          className="absolute right-0 top-full mt-2 w-[min(20rem,calc(100vw-1rem))] sm:w-96 max-sm:fixed max-sm:right-2 max-sm:top-12 max-sm:mt-0 rounded-2xl bg-[hsl(var(--surface-1))] border border-border shadow-2xl z-50 overflow-hidden flex flex-col text-xs font-medium animate-in fade-in zoom-in-95 duration-150"
        >
          {/* Header */}
          <div className="p-3 border-b border-border bg-[hsl(var(--surface-2))]/60 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-bold text-white text-xs">Activity Center</span>
              {unreadCount > 0 && (
                <span className="text-[10px] font-mono bg-primary/20 text-primary px-1.5 py-0.5 rounded-full font-bold">
                  {unreadCount} new
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllAsRead}
                  className="px-2 py-1 rounded-lg text-[10px] font-semibold text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))] transition-colors cursor-pointer flex items-center gap-1"
                >
                  <SimpleTooltip label="Mark all as read">
                    <HugeiconsIcon icon={CheckIcon} size={12} className="w-3 h-3 text-[hsl(var(--status-success))]" />
                    <span>Mark read</span>
                  </SimpleTooltip>
                </button>
              )}
              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearHistory}
                  className="p-1 rounded-lg text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--status-danger))] hover:bg-[hsl(var(--status-danger))]/10 transition-colors cursor-pointer"
                >
                  <SimpleTooltip label="Clear history">
                    <HugeiconsIcon icon={Trash2} size={14} className="w-3.5 h-3.5" />
                  </SimpleTooltip>
                </button>
              )}
            </div>
          </div>

          {/* Notifications List */}
          <div className="max-h-80 overflow-y-auto divide-y divide-white/[0.04] custom-scrollbar">
            {notifications.length === 0 ? (
              <div className="p-8 text-center text-[hsl(var(--muted-foreground))] space-y-1.5">
                <AnimatedBellIcon size={24} className="w-6 h-6 mx-auto mb-1 opacity-40 text-[hsl(var(--muted-foreground))]" isAnimated={false} />
                <p className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">No recent activity</p>
                <p className="text-[10px] text-[hsl(var(--muted-foreground))]">
                  Completed generations, failed jobs, and exports will appear here.
                </p>
              </div>
            ) : (
              notifications.map((item) => {
                const isCompleted = item.status === 'completed';
                const isFailed = item.status === 'failed';
                const isExport = item.status === 'export';

                return (
                  <div
                    key={item.id}
                    className={`p-3 transition-colors flex flex-col gap-1.5 ${
                      item.read ? 'hover:bg-[hsl(var(--surface-1))]' : 'bg-primary/[0.03] hover:bg-primary/[0.06]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 ${
                            isCompleted
                              ? 'bg-[hsl(var(--status-success))]/20 text-[hsl(var(--status-success))]'
                              : isFailed
                              ? 'bg-[hsl(var(--status-danger))]/20 text-[hsl(var(--status-danger))]'
                              : 'bg-primary/20 text-primary'
                          }`}
                        >
                          <HugeiconsIcon
                            icon={isCompleted ? CheckmarkCircle02Icon : isFailed ? AlertCircle : SparklesIcon}
                            size={12}
                            className="w-3 h-3"
                          />
                        </span>
                        <span className="font-semibold text-white text-[11px] truncate">{item.title}</span>
                      </div>
                      <span className="text-[9px] font-mono text-[hsl(var(--muted-foreground))] flex-shrink-0">
                        {formatTimestamp(item.timestamp)}
                      </span>
                    </div>

                    {item.description && (
                      <p className="text-[10px] text-[hsl(var(--muted-foreground))] leading-relaxed pl-5 break-words">
                        {item.description}
                      </p>
                    )}

                    {/* Action Links */}
                    <div className="flex items-center gap-2 pl-5 pt-0.5">
                      {item.jobId && (
                        <button
                          type="button"
                          onClick={() => {
                            setIsOpen(false);
                            navigateToMain('jobs');
                          }}
                          className="text-[10px] text-primary hover:underline font-semibold cursor-pointer"
                        >
                          View Job &rarr;
                        </button>
                      )}
                      {item.assetId && (
                        <button
                          type="button"
                          onClick={() => {
                            setIsOpen(false);
                            selectAsset(item.assetId!);
                            navigateToMain('workspace');
                          }}
                          className="text-[10px] text-[hsl(var(--muted-foreground))] hover:text-white hover:underline font-semibold cursor-pointer"
                        >
                          Select Asset
                        </button>
                      )}
                      {item.assetUrl && (
                        <a
                          href={item.assetUrl}
                          download
                          className="text-[10px] text-[hsl(var(--status-success))] hover:underline font-semibold flex items-center gap-0.5"
                        >
                          <HugeiconsIcon icon={DownloadIcon} size={10} className="w-2.5 h-2.5" />
                          <span>Download</span>
                        </a>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
