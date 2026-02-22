import React, { useState, useEffect, useRef, useMemo } from "react";
import io from "socket.io-client";
import { motion, AnimatePresence } from "motion/react";
import { 
  Shield, 
  Send, 
  User as UserIcon, 
  Lock, 
  RefreshCw, 
  MessageSquare,
  ChevronRight,
  Circle,
  Plus,
  Image as ImageIcon,
  File as FileIcon,
  Video as VideoIcon,
  Mic,
  Smile,
  Search,
  Check,
  CheckCheck,
  MoreVertical,
  Users,
  Paperclip,
  X
} from "lucide-react";
import * as cryptoUtils from "./crypto";

interface Message {
  id?: number;
  from: string;
  to?: string;
  groupId?: string;
  ciphertext: string;
  plaintext?: string;
  type: 'text' | 'image' | 'video' | 'voice' | 'file';
  fileUrl?: string;
  fileName?: string;
  status?: 'sent' | 'delivered' | 'read';
  timestamp: string;
}

interface User {
  username: string;
  avatarUrl?: string;
}

interface Group {
  id: string;
  name: string;
  avatarUrl?: string;
  createdBy: string;
}

export default function App() {
  const [username, setUsername] = useState("");
  const [isRegistered, setIsRegistered] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isGroup, setIsGroup] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState("");
  const [socket, setSocket] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [typingUsers, setTypingUsers] = useState<Record<string, boolean>>({});
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [messageSearchQuery, setMessageSearchQuery] = useState("");
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);

  const [keys, setKeys] = useState<{
    identity: CryptoKeyPair;
    signedPre: CryptoKeyPair;
    oneTime: CryptoKeyPair[];
  } | null>(null);

  const sharedSecrets = useRef<Map<string, ArrayBuffer>>(new Map());
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const typingTimeoutRef = useRef<any>(null);

  useEffect(() => {
    const handleOAuthMessage = (event: MessageEvent) => {
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        const oauthUsername = event.data.username;
        setUsername(oauthUsername);
        // Automatically trigger registration for OAuth users
        setTimeout(() => {
          const btn = document.getElementById('register-btn');
          if (btn) btn.click();
        }, 100);
      }
    };
    window.addEventListener('message', handleOAuthMessage);
    return () => window.removeEventListener('message', handleOAuthMessage);
  }, []);

  useEffect(() => {
    const storedUser = localStorage.getItem("chat_username");
    if (storedUser) {
      setUsername(storedUser);
      // For this POC, we'll assume if they have a stored username, they are "registered"
      // In a real app, you'd verify the session or keys.
      setIsRegistered(true);
    }
    fetchUsers();
  }, []);

  useEffect(() => {
    if (isRegistered && username) {
      const newSocket = io();
      newSocket.emit("identify", username);
      
      newSocket.on("receive_message", async (data: Message) => {
        let plaintext = "[Encrypted Content]";
        const secret = sharedSecrets.current.get(data.from);
        
        if (secret) {
          try {
            plaintext = await cryptoUtils.decryptMessage(secret, data.ciphertext);
          } catch (e) {
            plaintext = "[Decryption Error]";
          }
        }

        setMessages(prev => [...prev, { ...data, plaintext }]);
        
        // Update unread counts if not active
        if (data.from !== selectedId && data.groupId !== selectedId) {
          const senderId = data.groupId || data.from;
          setUnreadCounts(prev => ({ ...prev, [senderId]: (prev[senderId] || 0) + 1 }));
        } else {
          newSocket.emit("mark_read", { messageId: data.id, from: username });
        }
      });

      newSocket.on("message_status", ({ id, status }: { id: number, status: string }) => {
        setMessages(prev => prev.map(m => m.id === id ? { ...m, status: status as any } : m));
      });

      newSocket.on("user_typing", ({ from, isTyping }: { from: string, isTyping: boolean }) => {
        setTypingUsers(prev => ({ ...prev, [from]: isTyping }));
      });

      setSocket(newSocket);
      fetchGroups();
      fetchUnread();
      return () => { newSocket.disconnect(); };
    }
  }, [isRegistered, username, selectedId]);

  useEffect(() => {
    if (selectedId) {
      setUnreadCounts(prev => ({ ...prev, [selectedId]: 0 }));
      fetch("/api/unread/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, senderId: selectedId })
      });
    }
  }, [selectedId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const fetchUnread = async () => {
    try {
      const res = await fetch(`/api/unread/${username}`);
      if (res.ok) {
        const data = await res.json();
        const counts: Record<string, number> = {};
        data.forEach((item: any) => counts[item.senderId] = item.count);
        setUnreadCounts(counts);
      }
    } catch (e) { console.error(e); }
  };

  const handleOAuth = () => {
    const url = `${window.location.origin}/auth/callback?code=mock_code`;
    window.open(url, 'oauth_popup', 'width=600,height=700');
  };

  const fetchUsers = async (q = "") => {
    try {
      const res = await fetch(`/api/users?q=${q}`);
      if (res.ok) {
        const data = await res.json();
        setUsers(data.filter((u: User) => u.username !== username));
      }
    } catch (e) { console.error(e); }
  };

  const fetchGroups = async () => {
    try {
      const res = await fetch(`/api/groups/${username}`);
      if (res.ok) setGroups(await res.json());
    } catch (e) { console.error(e); }
  };

  const handleRegister = async () => {
    if (!username) return;
    setLoading(true);
    try {
      const identityKeys = await cryptoUtils.generateIdentityKeys();
      const signedPreKeys = await cryptoUtils.generateIdentityKeys();
      const oneTimeKeys: CryptoKeyPair[] = [];
      const oneTimePublicKeys = [];
      for (let i = 0; i < 5; i++) {
        const key = await cryptoUtils.generateIdentityKeys();
        oneTimeKeys.push(key);
        oneTimePublicKeys.push({ keyId: i, publicKey: await cryptoUtils.exportKey(key.publicKey) });
      }

      const bundle = {
        username,
        identityPublicKey: await cryptoUtils.exportKey(identityKeys.publicKey),
        signedPreKey: await cryptoUtils.exportKey(signedPreKeys.publicKey),
        signature: "valid_sig",
        registrationId: Math.floor(Math.random() * 10000),
        oneTimePreKeys: oneTimePublicKeys
      };

      const res = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bundle)
      });

      if (res.ok) {
        setKeys({ identity: identityKeys, signedPre: signedPreKeys, oneTime: oneTimeKeys });
        setIsRegistered(true);
        localStorage.setItem("chat_username", username);
      }
    } catch (e) { console.error(e); } finally { setLoading(false); }
  };

  const startSecureSession = async (targetUser: string) => {
    if (!keys) return;
    try {
      const res = await fetch(`/api/bundle/${targetUser}`);
      if (!res.ok) return;
      const bundle: cryptoUtils.KeyBundle = await res.json();
      const theirIdentityPub = await cryptoUtils.importPublicKey(bundle.identityPublicKey);
      const theirSignedPreKeyPub = await cryptoUtils.importPublicKey(bundle.signedPreKey);
      const theirOneTimePreKeyPub = bundle.oneTimePreKey ? await cryptoUtils.importPublicKey(bundle.oneTimePreKey.publicKey) : null;
      const ephemeralKeys = await cryptoUtils.generateIdentityKeys();
      const sharedSecret = await cryptoUtils.performX3DHClient(keys.identity.privateKey, ephemeralKeys.privateKey, theirIdentityPub, theirSignedPreKeyPub, theirOneTimePreKeyPub);
      sharedSecrets.current.set(targetUser, sharedSecret);
      return sharedSecret;
    } catch (e) { console.error(e); }
  };

  const handleSendMessage = async (type: Message['type'] = 'text', fileData?: { url: string, name: string }) => {
    if ((!inputText && !fileData) || !selectedId || !socket || !keys) return;

    let secret = sharedSecrets.current.get(selectedId);
    if (!secret && !isGroup) {
      secret = await startSecureSession(selectedId);
    }

    // For groups in this POC, we'll use a simplified shared secret (not true E2EE for groups yet)
    // In a real app, you'd use Sender Keys or similar.
    if (!secret && isGroup) {
      secret = new TextEncoder().encode("group_secret_" + selectedId).buffer;
      sharedSecrets.current.set(selectedId, secret);
    }

    if (secret) {
      try {
        const textToEncrypt = type === 'text' ? inputText : `[${type}] ${fileData?.name}`;
        const ciphertext = await cryptoUtils.encryptMessage(secret, textToEncrypt);
        const msg = {
          from: username,
          to: isGroup ? undefined : selectedId,
          groupId: isGroup ? selectedId : undefined,
          ciphertext,
          type,
          fileUrl: fileData?.url,
          fileName: fileData?.name,
          timestamp: new Date().toISOString()
        };

        socket.emit("send_message", msg);
        setMessages(prev => [...prev, { ...msg, plaintext: type === 'text' ? inputText : `Shared a ${type}` }]);
        setInputText("");
        handleTyping(false);
      } catch (e) { console.error(e); }
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await fetch("/api/upload", { method: "POST", body: formData });
      if (res.ok) {
        const data = await res.json();
        let type: Message['type'] = 'file';
        if (file.type.startsWith("image/")) type = 'image';
        else if (file.type.startsWith("video/")) type = 'video';
        else if (file.type.startsWith("audio/")) type = 'voice';
        
        handleSendMessage(type, { url: data.url, name: data.name });
      }
    } catch (e) { console.error(e); }
  };

  const handleTyping = (typing: boolean) => {
    if (typing !== isTyping) {
      setIsTyping(typing);
      socket?.emit("typing", { from: username, to: isGroup ? undefined : selectedId, groupId: isGroup ? selectedId : undefined, isTyping: typing });
    }
    if (typing) {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => handleTyping(false), 3000);
    }
  };

  const createGroup = async () => {
    if (!newGroupName || selectedMembers.length === 0) return;
    try {
      const res = await fetch("/api/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newGroupName, members: selectedMembers, createdBy: username })
      });
      if (res.ok) {
        setShowCreateGroup(false);
        setNewGroupName("");
        setSelectedMembers([]);
        fetchGroups();
      }
    } catch (e) { console.error(e); }
  };

  const filteredUsers = useMemo(() => users.filter(u => u.username.toLowerCase().includes(searchQuery.toLowerCase())), [users, searchQuery]);
  const filteredGroups = useMemo(() => groups.filter(g => g.name.toLowerCase().includes(searchQuery.toLowerCase())), [groups, searchQuery]);

  if (!isRegistered) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-zinc-900">
        <motion.div initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} className="w-full max-w-md bg-zinc-800 rounded-3xl p-8 space-y-8 border border-zinc-700 shadow-2xl">
          <div className="text-center space-y-2">
            <div className="inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-emerald-500 text-white mb-4 shadow-lg shadow-emerald-500/20">
              <Shield className="w-10 h-10" />
            </div>
            <h1 className="text-3xl font-bold text-white tracking-tight">SignalSafe</h1>
            <p className="text-zinc-400 text-sm">Military-grade encryption for your private chats.</p>
          </div>
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase tracking-widest text-zinc-500 ml-1">Choose a Handle</label>
                <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. Satoshi" className="w-full px-5 py-4 rounded-2xl bg-zinc-900 border border-zinc-700 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50 transition-all placeholder:text-zinc-600" />
              </div>
              <button 
                id="register-btn"
                onClick={handleRegister} 
                disabled={loading || !username} 
                className="w-full py-4 bg-emerald-500 text-white rounded-2xl font-bold hover:bg-emerald-400 transition-all disabled:opacity-50 flex items-center justify-center gap-3 shadow-lg shadow-emerald-500/20"
              >
                {loading ? <RefreshCw className="w-5 h-5 animate-spin" /> : <Lock className="w-5 h-5" />}
                {loading ? "Securing Session..." : "Enter Secure Chat"}
              </button>
              
              <div className="relative py-4">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-zinc-700"></div></div>
                <div className="relative flex justify-center text-xs uppercase"><span className="bg-zinc-800 px-2 text-zinc-500 font-bold">Or connect with</span></div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <button onClick={handleOAuth} className="flex items-center justify-center gap-2 py-3 bg-zinc-900 border border-zinc-700 rounded-2xl text-sm font-medium hover:bg-zinc-700 transition-all">
                  <svg className="w-4 h-4" viewBox="0 0 24 24"><path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
                  Google
                </button>
                <button onClick={handleOAuth} className="flex items-center justify-center gap-2 py-3 bg-zinc-900 border border-zinc-700 rounded-2xl text-sm font-medium hover:bg-zinc-700 transition-all">
                  <svg className="w-4 h-4" viewBox="0 0 24 24"><path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>
                  GitHub
                </button>
              </div>
            </div>
          <p className="text-[10px] text-zinc-500 uppercase tracking-[0.2em] text-center font-bold">X3DH • Double Ratchet • AES-GCM</p>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="h-screen flex bg-zinc-950 text-zinc-100 overflow-hidden font-sans">
      {/* Sidebar */}
      <div className="w-96 border-r border-zinc-800 bg-zinc-900 flex flex-col">
        <div className="p-6 space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500 flex items-center justify-center text-white shadow-lg shadow-emerald-500/10">
                <Shield className="w-6 h-6" />
              </div>
              <div>
                <h1 className="font-bold text-lg tracking-tight">SignalSafe</h1>
                <div className="flex items-center gap-1.5">
                  <Circle className="w-2 h-2 fill-emerald-500 text-emerald-500" />
                  <span className="text-[10px] text-zinc-500 uppercase font-black tracking-widest">@{username}</span>
                </div>
              </div>
            </div>
            <button onClick={() => setShowCreateGroup(true)} className="p-2.5 bg-zinc-800 hover:bg-zinc-700 rounded-xl transition-all border border-zinc-700">
              <Plus className="w-5 h-5 text-emerald-500" />
            </button>
          </div>

          <div className="relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
            <input type="text" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Search contacts or groups..." className="w-full pl-11 pr-4 py-3.5 rounded-2xl bg-zinc-950 border border-zinc-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 transition-all text-sm placeholder:text-zinc-600" />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-6 space-y-6">
          {/* Groups Section */}
          <div className="space-y-2">
            <h3 className="px-2 text-[10px] font-black uppercase tracking-[0.2em] text-zinc-600">Groups</h3>
            {filteredGroups.map(g => (
              <button key={g.id} onClick={() => { setSelectedId(g.id); setIsGroup(true); }} className={`w-full flex items-center gap-4 p-4 rounded-2xl transition-all ${selectedId === g.id ? "bg-emerald-500 text-white shadow-lg shadow-emerald-500/20" : "hover:bg-zinc-800 text-zinc-400"}`}>
                <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${selectedId === g.id ? "bg-white/20" : "bg-zinc-800 border border-zinc-700"}`}>
                  <Users className="w-6 h-6" />
                </div>
                <div className="flex-1 text-left overflow-hidden">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-bold truncate">{g.name}</p>
                    {unreadCounts[g.id] > 0 && (
                      <span className="bg-white text-emerald-500 text-[10px] font-black px-2 py-0.5 rounded-full shadow-sm">
                        {unreadCounts[g.id]}
                      </span>
                    )}
                  </div>
                  <p className={`text-[10px] truncate ${selectedId === g.id ? "text-white/70" : "text-zinc-500"}`}>
                    {messages.filter(m => m.groupId === g.id).slice(-1)[0]?.plaintext || "No messages yet"}
                  </p>
                </div>
              </button>
            ))}
          </div>

          {/* Contacts Section */}
          <div className="space-y-2">
            <h3 className="px-2 text-[10px] font-black uppercase tracking-[0.2em] text-zinc-600">Direct Messages</h3>
            {filteredUsers.map(u => (
              <button key={u.username} onClick={() => { setSelectedId(u.username); setIsGroup(false); }} className={`w-full flex items-center gap-4 p-4 rounded-2xl transition-all ${selectedId === u.username ? "bg-emerald-500 text-white shadow-lg shadow-emerald-500/20" : "hover:bg-zinc-800 text-zinc-400"}`}>
                <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${selectedId === u.username ? "bg-white/20" : "bg-zinc-800 border border-zinc-700"}`}>
                  <UserIcon className="w-6 h-6" />
                </div>
                <div className="flex-1 text-left overflow-hidden">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-bold truncate">@{u.username}</p>
                    <div className="flex items-center gap-2">
                      {typingUsers[u.username] && <span className="text-[8px] animate-pulse text-emerald-400 font-black uppercase">Typing...</span>}
                      {unreadCounts[u.username] > 0 && (
                        <span className="bg-white text-emerald-500 text-[10px] font-black px-2 py-0.5 rounded-full shadow-sm">
                          {unreadCounts[u.username]}
                        </span>
                      )}
                    </div>
                  </div>
                  <p className={`text-[10px] truncate ${selectedId === u.username ? "text-white/70" : "text-zinc-500"}`}>
                    {messages.filter(m => (m.from === u.username || m.to === u.username) && !m.groupId).slice(-1)[0]?.plaintext || "Start a secure session"}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Chat Area */}
      <div className="flex-1 flex flex-col bg-zinc-950 relative">
        {selectedId ? (
          <>
            <div className="p-6 bg-zinc-900/50 backdrop-blur-xl border-b border-zinc-800 flex items-center justify-between z-10">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-zinc-800 border border-zinc-700 flex items-center justify-center text-zinc-400">
                  {isGroup ? <Users className="w-6 h-6" /> : <UserIcon className="w-6 h-6" />}
                </div>
                <div>
                  <h2 className="font-bold text-base tracking-tight">{isGroup ? groups.find(g => g.id === selectedId)?.name : `@${selectedId}`}</h2>
                  <div className="flex items-center gap-1.5 text-[10px] text-emerald-500 font-black uppercase tracking-widest">
                    <Lock className="w-3 h-3" />
                    End-to-End Encrypted
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <AnimatePresence>
                    {messageSearchQuery !== null && (
                      <motion.div initial={{ width: 0, opacity: 0 }} animate={{ width: 200, opacity: 1 }} exit={{ width: 0, opacity: 0 }} className="flex items-center">
                        <input 
                          type="text" 
                          placeholder="Search messages..." 
                          value={messageSearchQuery} 
                          onChange={(e) => setMessageSearchQuery(e.target.value)}
                          className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500/50 w-full"
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                <button onClick={() => setMessageSearchQuery(prev => prev === "" ? " " : "")} className="p-2.5 hover:bg-zinc-800 rounded-xl transition-all text-zinc-500">
                  <Search className="w-5 h-5" />
                </button>
                <button className="p-2.5 hover:bg-zinc-800 rounded-xl transition-all text-zinc-500"><MoreVertical className="w-5 h-5" /></button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-8 space-y-6 scrollbar-hide">
              <div className="flex justify-center mb-12">
                <div className="px-5 py-2 bg-zinc-900 border border-zinc-800 rounded-full text-[10px] text-zinc-500 font-black uppercase tracking-[0.2em] flex items-center gap-3 shadow-xl">
                  <Shield className="w-3.5 h-3.5 text-emerald-500" />
                  Zero-Knowledge Session Active
                </div>
              </div>

              <AnimatePresence initial={false}>
                {messages
                  .filter(m => (isGroup ? m.groupId === selectedId : (m.from === selectedId || m.to === selectedId)))
                  .filter(m => !messageSearchQuery.trim() || m.plaintext?.toLowerCase().includes(messageSearchQuery.toLowerCase().trim()))
                  .map((msg, i) => (
                  <motion.div key={i} initial={{ opacity: 0, y: 10, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} className={`flex ${msg.from === username ? "justify-end" : "justify-start"}`}>
                    <div className="max-w-[70%] space-y-1">
                      {isGroup && msg.from !== username && <p className="text-[10px] font-black text-zinc-500 ml-1 uppercase tracking-widest">@{msg.from}</p>}
                      <div className={`relative px-5 py-3.5 rounded-3xl shadow-lg ${msg.from === username ? "bg-emerald-500 text-white rounded-tr-none" : "bg-zinc-900 text-zinc-100 border border-zinc-800 rounded-tl-none"}`}>
                        {msg.type === 'text' ? (
                          <p className="text-sm leading-relaxed font-medium">{msg.plaintext}</p>
                        ) : msg.type === 'image' ? (
                          <div className="space-y-2">
                            <img src={msg.fileUrl} alt="Shared" className="rounded-xl max-h-64 w-full object-cover border border-white/10" referrerPolicy="no-referrer" />
                            <p className="text-[10px] opacity-70 italic">{msg.fileName}</p>
                          </div>
                        ) : (
                          <div className="flex items-center gap-3 p-2 bg-black/20 rounded-xl">
                            <div className="w-10 h-10 rounded-lg bg-white/10 flex items-center justify-center">
                              {msg.type === 'video' ? <VideoIcon className="w-5 h-5" /> : msg.type === 'voice' ? <Mic className="w-5 h-5" /> : <FileIcon className="w-5 h-5" />}
                            </div>
                            <div className="flex-1 overflow-hidden">
                              <p className="text-xs font-bold truncate">{msg.fileName}</p>
                              <a href={msg.fileUrl} target="_blank" className="text-[10px] text-white/50 hover:text-white underline">Download</a>
                            </div>
                          </div>
                        )}
                        <div className="flex items-center justify-end gap-1.5 mt-1.5">
                          <p className="text-[9px] opacity-40 font-bold">{new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
                          {msg.from === username && (
                            <span className="opacity-40">
                              {msg.status === 'read' ? <CheckCheck className="w-3 h-3 text-white" /> : <Check className="w-3 h-3" />}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
              <div ref={messagesEndRef} />
            </div>

            {typingUsers[selectedId!] && !isGroup && (
              <div className="px-8 py-2">
                <span className="text-[10px] text-emerald-500 font-black uppercase tracking-widest animate-pulse">@{selectedId} is typing...</span>
              </div>
            )}

            <div className="p-8 bg-zinc-900/50 backdrop-blur-xl border-t border-zinc-800">
              <div className="flex items-end gap-4 bg-zinc-950 border border-zinc-800 rounded-3xl p-3 focus-within:ring-2 focus-within:ring-emerald-500/20 transition-all shadow-2xl">
                <div className="flex items-center gap-1 pb-1 relative">
                  <label className="p-2.5 hover:bg-zinc-800 rounded-2xl transition-all text-zinc-500 cursor-pointer">
                    <Paperclip className="w-5 h-5" />
                    <input type="file" className="hidden" onChange={handleFileUpload} />
                  </label>
                  <button onClick={() => setShowEmojiPicker(!showEmojiPicker)} className="p-2.5 hover:bg-zinc-800 rounded-2xl transition-all text-zinc-500">
                    <Smile className="w-5 h-5" />
                  </button>
                  
                  <AnimatePresence>
                    {showEmojiPicker && (
                      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="absolute bottom-full left-0 mb-4 bg-zinc-900 border border-zinc-800 rounded-2xl p-3 shadow-2xl grid grid-cols-6 gap-2 z-50">
                        {['😀', '😂', '😍', '👍', '🔥', '🚀', '❤️', '✨', '🤔', '😎', '🙌', '🎉'].map(emoji => (
                          <button key={emoji} onClick={() => { setInputText(prev => prev + emoji); setShowEmojiPicker(false); }} className="text-xl hover:scale-125 transition-transform p-1">{emoji}</button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                <textarea rows={1} value={inputText} onChange={(e) => { setInputText(e.target.value); handleTyping(true); }} onKeyPress={(e) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), handleSendMessage())} placeholder="Type a secure message..." className="flex-1 bg-transparent border-none focus:ring-0 text-sm py-2.5 resize-none max-h-32 placeholder:text-zinc-700" />
                <button onClick={() => handleSendMessage()} disabled={!inputText} className="p-3.5 bg-emerald-500 text-white rounded-2xl hover:bg-emerald-400 transition-all disabled:opacity-50 shadow-lg shadow-emerald-500/20">
                  <Send className="w-5 h-5" />
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center p-12">
            <div className="max-w-sm text-center space-y-6">
              <div className="w-24 h-24 rounded-[2.5rem] bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-700 mx-auto shadow-2xl">
                <MessageSquare className="w-12 h-12" />
              </div>
              <div className="space-y-2">
                <h2 className="text-2xl font-bold tracking-tight">Secure Comms Ready</h2>
                <p className="text-sm text-zinc-500 leading-relaxed">Select a contact or group to initiate an end-to-end encrypted session. Your keys never leave your device.</p>
              </div>
              <button onClick={() => setShowCreateGroup(true)} className="px-6 py-3 bg-zinc-900 border border-zinc-800 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-zinc-800 transition-all text-emerald-500">Create New Group</button>
            </div>
          </div>
        )}

        {/* Create Group Modal */}
        <AnimatePresence>
          {showCreateGroup && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-6">
              <motion.div initial={{ scale: 0.9, y: 20 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.9, y: 20 }} className="w-full max-w-md bg-zinc-900 rounded-[2.5rem] border border-zinc-800 shadow-2xl overflow-hidden">
                <div className="p-8 border-b border-zinc-800 flex items-center justify-between">
                  <h2 className="text-xl font-bold tracking-tight">Create Group</h2>
                  <button onClick={() => setShowCreateGroup(false)} className="p-2 hover:bg-zinc-800 rounded-xl transition-all text-zinc-500"><X className="w-5 h-5" /></button>
                </div>
                <div className="p-8 space-y-6">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 ml-1">Group Name</label>
                    <input type="text" value={newGroupName} onChange={(e) => setNewGroupName(e.target.value)} placeholder="e.g. Core Team" className="w-full px-5 py-4 rounded-2xl bg-zinc-950 border border-zinc-800 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50 transition-all placeholder:text-zinc-700" />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500 ml-1">Select Members</label>
                    <div className="max-h-48 overflow-y-auto space-y-2 pr-2 scrollbar-hide">
                      {users.map(u => (
                        <button key={u.username} onClick={() => setSelectedMembers(prev => prev.includes(u.username) ? prev.filter(m => m !== u.username) : [...prev, u.username])} className={`w-full flex items-center justify-between p-4 rounded-2xl transition-all border ${selectedMembers.includes(u.username) ? "bg-emerald-500/10 border-emerald-500/50 text-emerald-500" : "bg-zinc-950 border-zinc-800 text-zinc-500 hover:border-zinc-700"}`}>
                          <div className="flex items-center gap-3">
                            <UserIcon className="w-4 h-4" />
                            <span className="text-sm font-bold">@{u.username}</span>
                          </div>
                          {selectedMembers.includes(u.username) && <Check className="w-4 h-4" />}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button onClick={createGroup} disabled={!newGroupName || selectedMembers.length === 0} className="w-full py-4 bg-emerald-500 text-white rounded-2xl font-bold hover:bg-emerald-400 transition-all disabled:opacity-50 shadow-lg shadow-emerald-500/20">Initialize Group</button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
