import { ItemView, WorkspaceLeaf, setIcon, Notice } from 'obsidian';
import { CalendarViewType } from './types';
import { getWeekOfDate, formatDate, formatMonth, getTodayDate } from './dateUtils/dateUtilsIndex';
import { solarToLunar, getShortLunarText } from './lunar/lunar';
import { YearViewRenderer } from './views/YearView';
import { MonthViewRenderer } from './views/MonthView';
import { WeekViewRenderer } from './views/WeekView';
import { DayViewRenderer } from './views/DayView';
import { TaskViewRenderer } from './views/TaskView';
import { GanttViewRenderer } from './views/GanttView';
import { Toolbar } from './toolbar/toolbar';
import { Logger } from './utils/logger';
import { MonthViewClasses } from './utils/bem';

export const GC_VIEW_ID = 'gantt-calendar-view';

export class GCMainView extends ItemView {
	private currentDate: Date = new Date();
	private viewType: CalendarViewType = 'year';
	private resizeObserver: ResizeObserver | null = null;
	private plugin: any;
	private cacheUpdateListener: (() => void) | null = null;

	// 子视图渲染器
	private yearRenderer: YearViewRenderer;
	private monthRenderer: MonthViewRenderer;
	private weekRenderer: WeekViewRenderer;
	private dayRenderer: DayViewRenderer;
	private taskRenderer: TaskViewRenderer;
    private ganttRenderer: GanttViewRenderer;

	// 工具栏控制器
	private toolbar: Toolbar;

	constructor(leaf: WorkspaceLeaf, plugin: any) {
		super(leaf);
		this.plugin = plugin;
		// 使用设置中的默认视图
		this.viewType = plugin.settings.defaultView || 'year';
		// 存储 calendarView 引用到 plugin,供子渲染器访问
		this.plugin.calendarView = this;

		// 初始化子视图渲染器
		this.yearRenderer = new YearViewRenderer(this.app, plugin);
		this.monthRenderer = new MonthViewRenderer(this.app, plugin);
		this.weekRenderer = new WeekViewRenderer(this.app, plugin);
		this.dayRenderer = new DayViewRenderer(this.app, plugin);
		this.taskRenderer = new TaskViewRenderer(this.app, plugin);
        this.ganttRenderer = new GanttViewRenderer(this.app, plugin);

		// 初始化工具栏控制器
		this.toolbar = new Toolbar();
	}

	getViewType(): string {
		return GC_VIEW_ID;
	}

	getDisplayText(): string {
		return 'Gantt Calendar';
	}

	getIcon(): string {
		return 'calendar-days';
	}

	async onOpen(): Promise<void> {
		// 等待任务缓存准备完成
		if (this.plugin?.taskCache?.whenReady) {
			await this.plugin.taskCache.whenReady();
		}
		// 设置日历视图渲染器引用（用于排序和筛选功能）
		this.toolbar.setCalendarRenderers(
			this.dayRenderer,
			this.weekRenderer,
			this.monthRenderer,
			this.yearRenderer
		);
		this.render();
		this.setupResizeObserver();

		// 订阅缓存更新事件
		this.cacheUpdateListener = (filePath?: string) => {
			if (this.containerEl.isConnected) {
				this.incrementalRefresh(filePath);
			}
		};
		this.plugin?.taskCache?.onUpdate(this.cacheUpdateListener);
	}

	/**
	 * 增量刷新：根据当前视图类型调用对应的增量刷新方法
	 * @param filePath - 变更的文件路径（可选），甘特图可用于增量更新
	 */
	private incrementalRefresh(filePath?: string): void {
		switch (this.viewType) {
			case 'month':
				this.monthRenderer.refreshTasks();
				break;
			case 'week':
				this.weekRenderer.refreshTasks();
				break;
			case 'day':
				this.dayRenderer.refreshTasks();
				break;
			case 'task':
				this.taskRenderer.refreshTasks();
				break;
			case 'year':
				this.yearRenderer.refreshTasks();
				break;
			case 'gantt':
				// 调用甘特图的增量更新
				this.ganttRenderer.refreshTasks();
				break;
		}
	}

	public refreshSettings(): void {
		// 重新渲染内容
		this.render();
	}

	async onClose(): Promise<void> {
		// Unsubscribe from cache updates
		if (this.cacheUpdateListener) {
			this.plugin?.taskCache?.offUpdate(this.cacheUpdateListener);
			this.cacheUpdateListener = null;
		}

		// Cleanup renderers
		this.yearRenderer.runDomCleanups();
		this.monthRenderer.runDomCleanups();
		this.weekRenderer.runDomCleanups();
		this.dayRenderer.runDomCleanups();
		this.taskRenderer.runDomCleanups();

		// Cleanup resize observer
		if (this.resizeObserver) {
			this.resizeObserver.disconnect();
		}
	}

	private setupResizeObserver(): void {
		// 监听容器大小变化，重新计算年视图农历显示
		const content = this.containerEl.children[1];
		if (!content) return;

		try {
			this.resizeObserver = new ResizeObserver(() => {
				if (this.viewType === 'year') {
					this.yearRenderer.updateAllMonthCards();
				}
			});

			this.resizeObserver.observe(content);
		} catch (e) {
			// ResizeObserver not supported, fail silently
		}
	}

	private render(): void {
		const startTime = performance.now();
		Logger.debug('GCMainView', `render() called, viewType: ${this.viewType}`);

		// 清理上一次渲染的资源
		this.yearRenderer.runDomCleanups();
		this.monthRenderer.runDomCleanups();
		this.weekRenderer.runDomCleanups();
		this.dayRenderer.runDomCleanups();
		this.taskRenderer.runDomCleanups();

		const container = this.containerEl.children[1];
		container.empty();
		container.removeClass('gantt-root');

		// Create toolbar
		const toolbarContainer = container.createDiv('calendar-toolbar');
		this.toolbar.render(toolbarContainer, {
			currentViewType: this.viewType,
			currentDate: this.currentDate,
			titleText: this.getViewTitle(),
			showViewNavButtonText: this.plugin?.settings?.showViewNavButtonText ?? true,
			globalFilterText: this.plugin?.settings?.globalTaskFilter,
			taskRenderer: this.taskRenderer,
			ganttRenderer: this.ganttRenderer,
			dayRenderer: this.dayRenderer,
			weekRenderer: this.weekRenderer,
			plugin: this.plugin,
			onViewSwitch: (type) => this.switchView(type),
			onPrevious: () => this.previousPeriod(),
			onToday: () => this.goToToday(),
			onNext: () => this.nextPeriod(),
			onFilterChange: () => {
				// 任务视图：只刷新任务列表，不重新渲染工具栏
				if (this.viewType === 'task') {
					this.taskRenderer.refreshTaskList();
				} else {
					this.render();
				}
			},
			onRender: () => this.render(),  // 仅重新渲染视图，不刷新缓存
			onRefresh: async () => {
				await this.plugin.taskCache.initialize(
					this.plugin.settings.globalTaskFilter,
					this.plugin.settings.enabledTaskFormats
				);
				this.render();
			}
		});

		// Create calendar content
		const content = container.createDiv('calendar-content');
		// 甘特图模式下限定滚动区域在内容容器内，并让根容器禁用外部滚动
		if (this.viewType === 'gantt') {
			content.addClass('gantt-mode');
			container.addClass('gantt-root');
		} else {
			content.removeClass('gantt-mode');
		}
		this.renderCalendarContent(content);

		// 年视图应用农历字号
		if (this.viewType === 'year') {
			this.yearRenderer.applyLunarFontSize(content);
		}

		const elapsed = performance.now() - startTime;
		Logger.debug('GCMainView', `render() completed in ${elapsed.toFixed(2)}ms`);
	}

	private renderCalendarContent(content: HTMLElement): void {
		switch (this.viewType) {
			case 'year':
				this.yearRenderer.render(content, this.currentDate);
				break;
			case 'month':
				this.monthRenderer.render(content, this.currentDate);
				break;
			case 'week':
				this.weekRenderer.render(content, this.currentDate);
				break;
			case 'day':
				this.dayRenderer.render(content, this.currentDate);
				break;
			case 'task':
				this.taskRenderer.render(content, this.currentDate);
				break;
            case 'gantt':
                this.ganttRenderer.render(content, this.currentDate);
                break;
		}
	}

	// ===== 公共方法供子渲染器调用 =====

	public selectDate(date: Date): void {
		this.currentDate = new Date(date);
		if (this.viewType !== 'day') {
			this.viewType = 'day';
		}
		this.render();
	}

	public switchView(type: CalendarViewType): void {
		this.viewType = type;
		this.render();
	}

	// ===== 导航方法 =====

	private previousPeriod(): void {
		const date = new Date(this.currentDate);
		switch (this.viewType) {
			case 'year':
				date.setFullYear(date.getFullYear() - 1);
				break;
			case 'month':
				date.setMonth(date.getMonth() - 1);
				break;
			case 'week':
				date.setDate(date.getDate() - 7);
				break;
			case 'day':
				date.setDate(date.getDate() - 1);
				break;
			case 'task':
				return;
            case 'gantt':
                return;
		}
		this.currentDate = date;
		this.render();
	}

	private nextPeriod(): void {
		const date = new Date(this.currentDate);
		switch (this.viewType) {
			case 'year':
				date.setFullYear(date.getFullYear() + 1);
				break;
			case 'month':
				date.setMonth(date.getMonth() + 1);
				break;
			case 'week':
				date.setDate(date.getDate() + 7);
				break;
			case 'day':
				date.setDate(date.getDate() + 1);
				break;
			case 'task':
				return;
            case 'gantt':
                return;
		}
		this.currentDate = date;
		this.render();
	}

	private goToToday(): void {
		if (this.viewType === 'task' || this.viewType === 'gantt') {
			Logger.debug('GCMainView', 'goToToday skipped for non-calendar view', { viewType: this.viewType });
			return;
		}
		const isMonthView = this.viewType === 'month';
		this.currentDate = getTodayDate();
		Logger.debug('GCMainView', 'goToToday triggered', {
			viewType: this.viewType,
			today: this.currentDate.toISOString(),
			shouldScrollMonth: isMonthView
		});
		this.render();
		if (isMonthView) {
			this.scrollMonthViewToTodayWeek();
		}
	}

	/**
	 * 月视图回到今天后滚动到今天所在周
	 */
	private scrollMonthViewToTodayWeek(): void {
		const scrollToTodayWeek = (source: string): boolean => {
			if (this.viewType !== 'month') {
				Logger.debug('GCMainView', 'Skip month today-week scroll: view changed', { source, viewType: this.viewType });
				return false;
			}
			const calendarContent = this.containerEl.querySelector('.calendar-content') as HTMLElement | null;
			if (!calendarContent) {
				Logger.debug('GCMainView', 'Skip month today-week scroll: calendar content missing', { source });
				return false;
			}

			const todayCell = calendarContent.querySelector(`.${MonthViewClasses.modifiers.today}`) as HTMLElement | null;
			if (!todayCell) {
				Logger.debug('GCMainView', 'Skip month today-week scroll: today cell missing', { source });
				return false;
			}

			// 先确保滚动容器链路可用，避免某些平台下滚动命中错误容器
			todayCell.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });

			const contentRect = calendarContent.getBoundingClientRect();
			const todayRect = todayCell.getBoundingClientRect();
			const rowCenter = todayRect.top + todayRect.height / 2;
			const viewportCenter = contentRect.top + calendarContent.clientHeight / 2;
			const targetScrollTop = calendarContent.scrollTop + (rowCenter - viewportCenter);
			const maxScrollTop = Math.max(0, calendarContent.scrollHeight - calendarContent.clientHeight);
			if (maxScrollTop <= 0) {
				Logger.debug('GCMainView', 'Skip month today-week scroll: waiting for scrollable height', {
					source,
					scrollHeight: calendarContent.scrollHeight,
					clientHeight: calendarContent.clientHeight
				});
				return false;
			}
			calendarContent.scrollTop = Math.max(0, Math.min(targetScrollTop, maxScrollTop));
			Logger.debug('GCMainView', 'Month today-week scroll applied', {
				source,
				targetScrollTop,
				maxScrollTop,
				actualScrollTop: calendarContent.scrollTop
			});
			return true;
		};

		// 任务列表是异步填充的，分阶段重试可避免定位被后续布局顶掉
		const retryDelays = [0, 60, 180, 360, 720, 1200];
		retryDelays.forEach((delay) => {
			window.setTimeout(() => {
				scrollToTodayWeek(`retry-${delay}ms`);
			}, delay);
		});
	}

	private getViewTitle(): string {
		const monthAbbreviations = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

		switch (this.viewType) {
			case 'year':
				return this.currentDate.getFullYear().toString();
			case 'month':
				return monthAbbreviations[this.currentDate.getMonth()];
			case 'week': {
				const week = getWeekOfDate(this.currentDate, undefined, !!(this.plugin?.settings?.startOnMonday));
				const start = formatDate(week.startDate, 'MM/dd');
				const end = formatDate(week.endDate, 'MM/dd');
				return `W${week.weekNumber}(${start}-${end})`;
			}
			case 'day':
				return formatDate(this.currentDate, 'MM/dd');
			case 'task':
				return '任务视图';
            case 'gantt':
                return '甘特图视图';
		}
	}
}
