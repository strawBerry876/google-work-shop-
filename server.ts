import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";
import multer from "multer";
import { v4 as uuidv4 } from "uuid";
import fs from "fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new Database("chat.db");

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir);
}

// Initialize Database with expanded schema
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    email TEXT,
    avatarUrl TEXT,
    identityPublicKey TEXT NOT NULL,
    signedPreKey TEXT NOT NULL,
    signature TEXT NOT NULL,
    registrationId INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    avatarUrl TEXT,
    createdBy TEXT NOT NULL,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS group_members (
    groupId TEXT NOT NULL,
    username TEXT NOT NULL,
    PRIMARY KEY(groupId, username),
    FOREIGN KEY(groupId) REFERENCES groups(id),
    FOREIGN KEY(username) REFERENCES users(username)
  );

  CREATE TABLE IF NOT EXISTS one_time_pre_keys (
    username TEXT NOT NULL,
    keyId INTEGER NOT NULL,
    publicKey TEXT NOT NULL,
    FOREIGN KEY(username) REFERENCES users(username)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fromUser TEXT NOT NULL,
    toUser TEXT, -- Null if group message
    groupId TEXT, -- Null if direct message
    type TEXT DEFAULT 'text', -- 'text', 'image', 'video', 'voice', 'file'
    ciphertext TEXT NOT NULL,
    fileUrl TEXT,
    fileName TEXT,
    status TEXT DEFAULT 'sent', -- 'sent', 'delivered', 'read'
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS unread_counts (
    username TEXT NOT NULL,
    senderId TEXT NOT NULL, -- username or groupId
    count INTEGER DEFAULT 0,
    PRIMARY KEY(username, senderId)
  );
`);

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: "*" },
  });

  app.use(express.json());
  app.use("/uploads", express.static(uploadsDir));

  // Multer config for file uploads
  const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadsDir),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname);
      cb(null, `${uuidv4()}${ext}`);
    },
  });
  const upload = multer({ storage });

  // Request logging
  app.use((req, res, next) => {
    console.log(`${req.method} ${req.url}`);
    next();
  });

  // API Routes
  app.post("/api/register", (req, res) => {
    const { username, email, avatarUrl, identityPublicKey, signedPreKey, signature, registrationId, oneTimePreKeys } = req.body;
    try {
      db.prepare(`
        INSERT OR REPLACE INTO users (username, email, avatarUrl, identityPublicKey, signedPreKey, signature, registrationId)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(username, email || null, avatarUrl || null, identityPublicKey, signedPreKey, signature, registrationId);

      db.prepare("DELETE FROM one_time_pre_keys WHERE username = ?").run(username);
      const insertKey = db.prepare("INSERT INTO one_time_pre_keys (username, keyId, publicKey) VALUES (?, ?, ?)");
      for (const key of oneTimePreKeys) {
        insertKey.run(username, key.keyId, key.publicKey);
      }
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  app.get("/api/users", (req, res) => {
    const { q } = req.query;
    let users;
    if (q) {
      users = db.prepare("SELECT username, avatarUrl FROM users WHERE username LIKE ?").all(`%${q}%`);
    } else {
      users = db.prepare("SELECT username, avatarUrl FROM users").all();
    }
    res.json(users);
  });

  app.get("/api/bundle/:username", (req, res) => {
    const { username } = req.params;
    const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username) as any;
    if (!user) return res.status(404).json({ error: "User not found" });

    const otpk = db.prepare("SELECT * FROM one_time_pre_keys WHERE username = ? LIMIT 1").get(username) as any;
    if (otpk) {
      db.prepare("DELETE FROM one_time_pre_keys WHERE username = ? AND keyId = ?").run(username, otpk.keyId);
    }

    res.json({
      identityPublicKey: user.identityPublicKey,
      signedPreKey: user.signedPreKey,
      signature: user.signature,
      registrationId: user.registrationId,
      oneTimePreKey: otpk ? { keyId: otpk.keyId, publicKey: otpk.publicKey } : null
    });
  });

  // Group Routes
  app.post("/api/groups", (req, res) => {
    const { name, members, createdBy } = req.body;
    const groupId = uuidv4();
    try {
      db.prepare("INSERT INTO groups (id, name, createdBy) VALUES (?, ?, ?)").run(groupId, name, createdBy);
      const insertMember = db.prepare("INSERT INTO group_members (groupId, username) VALUES (?, ?)");
      [...new Set([...members, createdBy])].forEach(username => {
        insertMember.run(groupId, username);
      });
      res.json({ id: groupId, name });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  app.get("/api/groups/:username", (req, res) => {
    const { username } = req.params;
    const groups = db.prepare(`
      SELECT g.* FROM groups g
      JOIN group_members gm ON g.id = gm.groupId
      WHERE gm.username = ?
    `).all(username);
    res.json(groups);
  });

  // File Upload Route
  app.post("/api/upload", upload.single("file"), (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    res.json({ 
      url: `/uploads/${req.file.filename}`,
      name: req.file.originalname,
      type: req.file.mimetype
    });
  });

  // Search Messages
  app.get("/api/messages/search", (req, res) => {
    const { q, username, targetId } = req.query;
    // Note: In E2EE, we can't search ciphertext on server. 
    // This would normally be done client-side. 
    // For this POC, we'll just return all messages for that conversation.
    const messages = db.prepare(`
      SELECT * FROM messages 
      WHERE (fromUser = ? AND toUser = ?) 
      OR (fromUser = ? AND toUser = ?)
      OR (groupId = ?)
      ORDER BY timestamp ASC
    `).all(username, targetId, targetId, username, targetId);
    res.json(messages);
  });

  // OAuth Callback (Mock for demonstration, but follows real flow structure)
  app.get("/auth/callback", (req, res) => {
    const { code } = req.query;
    // In a real app, you'd exchange the code for tokens here
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', username: 'oauth_user_' + Math.floor(Math.random()*1000) }, '*');
              window.close();
            } else {
              window.location.href = '/';
            }
          </script>
          <p>Authentication successful. This window should close automatically.</p>
        </body>
      </html>
    `);
  });

  // Unread counts logic
  app.get("/api/unread/:username", (req, res) => {
    const { username } = req.params;
    const counts = db.prepare("SELECT * FROM unread_counts WHERE username = ?").all(username);
    res.json(counts);
  });

  app.post("/api/unread/reset", (req, res) => {
    const { username, senderId } = req.body;
    db.prepare("INSERT OR REPLACE INTO unread_counts (username, senderId, count) VALUES (?, ?, 0)").run(username, senderId);
    res.json({ success: true });
  });

  // API 404 handler
  app.use("/api/*", (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });

  // Socket.io for real-time delivery
  const userSockets = new Map<string, string>();

  io.on("connection", (socket) => {
    socket.on("identify", (username: string) => {
      userSockets.set(username, socket.id);
      // Join rooms for all groups the user is in
      const groups = db.prepare("SELECT groupId FROM group_members WHERE username = ?").all(username) as any[];
      groups.forEach(g => socket.join(g.groupId));
      console.log(`User ${username} identified and joined ${groups.length} groups`);
    });

    socket.on("send_message", (data: any) => {
      const { from, to, groupId, ciphertext, type, fileUrl, fileName } = data;
      
      const result = db.prepare(`
        INSERT INTO messages (fromUser, toUser, groupId, ciphertext, type, fileUrl, fileName) 
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(from, to || null, groupId || null, ciphertext, type || 'text', fileUrl || null, fileName || null);

      const messageId = result.lastInsertRowid;
      const payload = { ...data, id: messageId, timestamp: new Date().toISOString(), status: 'sent' };

      if (groupId) {
        io.to(groupId).emit("receive_message", payload);
      } else if (to) {
        const targetSocketId = userSockets.get(to);
        if (targetSocketId) {
          io.to(targetSocketId).emit("receive_message", payload);
          // Update status to delivered if target is online
          db.prepare("UPDATE messages SET status = 'delivered' WHERE id = ?").run(messageId);
          io.to(socket.id).emit("message_status", { id: messageId, status: 'delivered' });
        }
      }
    });

    socket.on("typing", (data: { from: string, to?: string, groupId?: string, isTyping: boolean }) => {
      if (data.groupId) {
        socket.to(data.groupId).emit("user_typing", data);
      } else if (data.to) {
        const targetSocketId = userSockets.get(data.to);
        if (targetSocketId) {
          io.to(targetSocketId).emit("user_typing", data);
        }
      }
    });

    socket.on("mark_read", (data: { messageId: number, from: string }) => {
      db.prepare("UPDATE messages SET status = 'read' WHERE id = ?").run(data.messageId);
      const msg = db.prepare("SELECT fromUser FROM messages WHERE id = ?").get(data.messageId) as any;
      if (msg) {
        const targetSocketId = userSockets.get(msg.fromUser);
        if (targetSocketId) {
          io.to(targetSocketId).emit("message_status", { id: data.messageId, status: 'read' });
        }
      }
    });

    socket.on("disconnect", () => {
      for (const [username, id] of userSockets.entries()) {
        if (id === socket.id) {
          userSockets.delete(username);
          break;
        }
      }
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.join(__dirname, "dist", "index.html"));
    });
  }

  const PORT = 3000;
  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
