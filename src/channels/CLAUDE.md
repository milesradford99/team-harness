@../../docs/modules/channels.md

## 文件

新加文件先在这里写一行它负责什么（治理检查核对）。一个文件只做一件事；文件超过 300 行、函数超过 80 行，CI 会拦下，先想清楚怎么拆。

- `index.ts`：模块对外的唯一入口
- `terminal.ts`：终端适配器，调试和自动化测试用；一行输入就是一条命令，`/say` 发普通消息，`/bot` 当作别的机器人发消息，`/group`、`/thread`、`/as` 换群、话题、发言人，`/chat`、`/private` 去主聊天和私聊，`/quote` 引用卡片，`/click` 点卡片、提交表单，`/supplement` 设群的补充提示词
- `terminal-card.ts`：终端里的卡片怎么写成一行行文字，`/click` 后面填的怎么读成表单，纯函数
- `feishu.ts`：飞书适配器：长连接收消息和卡片回调，查群里有没有公司外的人
- `feishu-socket.ts`：飞书长连接：连上、断了重连、现在连着没有
- `feishu-bots.ts`：几个飞书应用合成一个渠道：按线程所属的机器人分给各自的适配器（D-88）
- `feishu-api.ts`：飞书开放平台接口（发消息、卡片实体、按话题拉消息、群信息、群成员、机器人信息）
- `feishu-http.ts`：给飞书开放平台发请求：超时、重试、错误码
- `feishu-needs.ts`：大脑要哪些飞书权限、事件和回调，少了哪项会怎样
- `feishu-setup.ts`：一键建好飞书应用，或者给已有的应用补权限，点确认的人是谁也一起拿回来
- `feishu-office.ts`：不起长连接直接问飞书：权限齐不齐、机器人在哪些群、群里有谁；建群
- `feishu-format.ts`：飞书消息格式：收到的内容转文本、判断 @ 大脑；发出的富文本
- `feishu-files.ts`：飞书消息里的附件：认出有哪些、下载；发文件进话题（D-74）
- `feishu-places.ts`：一个线程在飞书里怎么说话：话题、主聊天、不支持话题的群；在卡片下面开话题（D-69）
- `feishu-ends.ts`：每个话题最新一条消息的位置，话题链接打开后停在那里
- `feishu-forward.ts`：把合并转发展开成带署名的文字（D-74）
- `feishu-cards.ts`：把一张卡片送到飞书：流式更新、没有权限或额度时退回普通卡片、长回答接着发
- `feishu-card-format.ts`：把通用的卡片画成飞书卡片 JSON 2.0，长回答切段
- `feishu-text.ts`：卡片上的字号和粗细，只在这里定（D-133）
- `feishu-buttons.ts`：卡片按钮的样子和顺序，只在这里定（D-131）
- `feishu-form.ts`：把几个问题画成飞书的表单，单独的输入框也在这里，从回调里读出选了和填了什么（D-132）
- `feishu-markdown.ts`：发给飞书的 Markdown 预处理：列表和引用里的代码块移到行首、修补标点旁失效的加粗、卡片里转义标签和图片
- `feishu-card-text.ts`：把收到的和历史里的卡片 JSON 读成文字，认不出的不外传（D-88）
- `feishu-names.ts`：群成员的名字，带缓存
- `feishu-announcement.ts`：读群公告，作为群的补充提示词：先问版本，变了才取内容（D-128）
- `feishu-announcement-text.ts`：把新旧两种格式的群公告转成 Markdown
- `feishu-proxy.ts`：只能经 HTTP 代理出网时，让飞书长连接也走代理
- `feishu-posted.ts`：哪些推送算群里的新消息，报给会话层，由消息触发的任务用，纯函数（D-135）
- `feishu-history.ts`：飞书话题和主聊天的历史：从新往旧翻到游标为止（D-51）；取被引用的那一条
- `feishu-events.ts`：长连接推来的两种事件的字段
