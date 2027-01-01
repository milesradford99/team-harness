@../../docs/modules/task-page.md

## 文件

新加文件先在这里写一行它负责什么（治理检查核对）。`page/` 里的在使用的人的浏览器里运行，只能用浏览器自带的功能、`seal.ts` 和类型。

- `index.ts`：对外的唯一入口
- `service.ts`：解开一个请求、认出是谁、交给会话层、把答复加密；登录链接和退出
- `store.ts`：两张表：没用过的登录链接，登录过的设备
- `seal.ts`：加密和解密，服务和网页用同一份
- `protocol.ts`：网页能问什么、答复是什么样，只有类型
- `door.ts`：起看管端口的进程，和它收发消息
- `door-child.ts`：看管端口的进程里跑的：发固定的网页文件，转交加密的内容
- `wire.ts`：这两个进程之间怎么分出一条条消息
- `assets.ts`：把网页文件准备成浏览器能直接用的样子
- `style.ts`：网页的样式：颜色，和窄窗口的样子
- `style-wide.ts`：窗口宽时三栏的样式
- `page/main.ts`：网页的入口：点击、输入、定时刷新
- `page/screen.ts`：把状态画到屏幕上、返回键、底部的一句话
- `page/api.ts`：设备的登录、发请求、校正时间
- `page/state.ts`：现在看的是哪一页、哪一件，清单怎么分组
- `page/list.ts`：两页清单怎么画
- `page/wide.ts`：窗口宽时的左边和中间两栏怎么画
- `page/detail.ts`：一件任务怎么画
- `page/form.ts`：几个问题一起回答：选项、输入框和提交
- `page/schedule.ts`：定时任务的详情和运行记录
- `page/sheet.ts`：弹出的选择和新任务
- `page/find.ts`：搜索全部任务，取新任务能选的群
- `page/keys.ts`：键盘操作
- `page/swipe.ts`：左右滑
- `page/icons.ts`：图标
- `page/text.ts`：转义、时间怎么写
