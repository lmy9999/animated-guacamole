# SSH 执行服务器部署指南

由于 **Supabase 免费版 Edge Functions 不支持执行系统命令**，我们需要部署一个独立的 Node.js 服务来处理 SSH 请求。

## 快速部署（推荐使用 Railway）

### 步骤 1: 准备代码

代码位于 `ssh-server/` 目录：

```
ssh-server/
├── server.js      # 主服务器代码
└── package.json   # 依赖配置
```

### 步骤 2: 部署到 Railway

1. 访问 https://railway.app 并登录（可用 GitHub 账号）
2. 点击 "New Project" → "Deploy from GitHub repo"
3. 选择你的代码仓库
4. Railway 会自动检测 Node.js 项目

### 步骤 3: 配置环境变量

在 Railway 项目设置中添加：

| 变量名 | 值 | 说明 |
|--------|-----|------|
| `SSH_API_KEY` | `your-secret-key` | 自定义一个安全的 API Key |
| `PORT` | `3000` | Railway 会自动设置 |

### 步骤 4: 获取部署 URL

部署完成后，Railway 会给你一个 URL，例如：
```
https://my-ssh-server.up.railway.app
```

### 步骤 5: 配置小程序

在小程序的 `config/dev.env.ts` 或 `config/prod.env.ts` 中添加：

```javascript
TARO_APP_SSH_SERVER_URL=https://my-ssh-server.up.railway.app
TARO_APP_SSH_API_KEY=your-secret-key
```

---

## 其他部署方式

### Render

1. 访问 https://render.com 并登录
2. 点击 "New" → "Web Service"
3. 连接 GitHub 仓库
4. 设置：
   - **Root Directory**: `ssh-server`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
5. 添加环境变量 `SSH_API_KEY`

### Vercel

1. 在 `ssh-server/` 目录创建 `vercel.json`:
```json
{
  "version": 2,
  "builds": [
    {
      "src": "server.js",
      "use": "@vercel/node"
    }
  ],
  "routes": [
    {
      "src": "/(.*)",
      "dest": "server.js"
    }
  ]
}
```

2. 部署命令：
```bash
npm i -g vercel
cd ssh-server
vercel
```

3. 添加环境变量 `SSH_API_KEY`

### 自己的 VPS

```bash
cd ssh-server
npm install
# 设置环境变量
export SSH_API_KEY=your-secret-key
export PORT=3000
npm start
```

---

## 本地测试

```bash
cd ssh-server
npm install
export SSH_API_KEY=test-key
export PORT=3000
npm start

# 测试接口
curl -X POST http://localhost:3000/ssh_execute \
  -H "Content-Type: application/json" \
  -H "x-api-key: test-key" \
  -d '{
    "host": "your-server.com",
    "port": 22,
    "username": "root",
    "password": "your-password",
    "command": "echo hello"
  }'
```

---

## 安全建议

1. **使用私钥认证**：密码认证需要 sshpass，可能未安装
2. **设置强 API Key**：使用随机字符串，至少 32 位
3. **启用限流**：服务器内置每分钟 10 次请求限制
4. **使用 HTTPS**：所有部署平台都提供免费 HTTPS

---

## 常见问题

### Q: 服务器返回 "sshpass: command not found"
A: 服务器未安装 sshpass，请使用私钥认证方式

### Q: 连接超时
A: 检查服务器防火墙是否开放了 SSH 端口（默认 22）

### Q: 认证失败
A: 检查用户名、密码或私钥是否正确
