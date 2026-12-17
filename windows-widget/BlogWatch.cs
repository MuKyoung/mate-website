using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;

namespace MateCalendar
{
    /// <summary>블로그 소식 하나 - 내 글에 달린 댓글 · 공감, 내 댓글에 달린 답글(Hub 의 BlogActivity 와 같은 모양)</summary>
    internal sealed class BlogItem
    {
        /// <summary>'c:&lt;댓글 id&gt;' · 'l:&lt;공감 id&gt;' - Hub 와 같은 이름</summary>
        public string Id = "";
        public string Kind = "comment"; // comment · reply · like
        public string Post = "", PostTitle = "";
        public string? Who;
        public string Text = "";
        public string? Comment;
        public string At = "";

        public Dictionary<string, object?> ToRow() => new Dictionary<string, object?>
        {
            ["id"] = Id, ["kind"] = Kind, ["post"] = Post, ["postTitle"] = PostTitle, ["who"] = Who,
            ["text"] = Text, ["comment"] = Comment, ["at"] = At,
        };

        public static BlogItem From(Dictionary<string, object?> r) => new BlogItem
        {
            Id = r.Str("id"), Kind = r.Str("kind", "comment"), Post = r.Str("post"), PostTitle = r.Str("postTitle"),
            Who = r.StrOrNull("who"), Text = r.Str("text"), Comment = r.StrOrNull("comment"), At = r.Str("at"),
        };
    }

    internal sealed class BlogRead
    {
        public List<BlogItem> Items = new List<BlogItem>();
        /// <summary>다음에 읽을 자리 - 읽은 새 줄 가운데 가장 늦은 시각(서버 시계, 나와 상관없는 줄 포함). 새 줄이 없으면 null</summary>
        public string? Mark;
        /// <summary>한 번에 다 못 읽었다(200줄) - Mark 뒤를 이어 읽는다</summary>
        public bool Truncated;
    }

    /// <summary>
    /// 블로그 소식 지켜보기(1.0.9) - 1분마다 지난번 뒤에 달린 댓글 · 공감만 읽어(Api.BlogSince) 나에게 온 것을 고른다.
    /// 처음 볼 때는 기준만 잡고 알리지 않는다(지난 소식은 Hub 블로그의 '내 글 소식'에 있다).
    /// 알린 소식 · 아직 위젯에서 안 본 소식은 이 PC 에 DPAPI 로 둔다(blog.bin - 댓글 글이 들어 있다).
    /// 서버 시계로 읽은 자리를 잡으므로 이 PC 시계가 틀려도 빠뜨리지 않는다. 늦게 커밋된 줄을 놓치지 않게 3분 겹쳐 읽고, 알린 id 로 거른다
    /// </summary>
    internal sealed class BlogWatch
    {
        public const string File = "blog.bin";
        private const int KeepSent = 400, KeepUnseen = 50;
        private static readonly TimeSpan Overlap = TimeSpan.FromMinutes(3), Keep = TimeSpan.FromDays(30), FirstBack = TimeSpan.FromDays(1);

        private string _uid = "";
        private string? _mark;
        private readonly List<string> _sent = new List<string>();
        private readonly List<BlogItem> _unseen = new List<BlogItem>();
        private readonly bool _scratch;

        public BlogWatch(bool scratch = false) { _scratch = scratch; }

        /// <summary>위젯에서 아직 안 본 소식(새것부터)</summary>
        public IReadOnlyList<BlogItem> Unseen => _unseen;

        /// <summary>
        /// 새 소식을 읽는다. 처음(이 계정으로 처음)이면 기준만 잡고 빈 목록. 돌려준 것은 '안 본 소식'에도 들어간다
        /// </summary>
        public async Task<List<BlogItem>> Check(string uid)
        {
            Load(uid);
            bool first = _mark == null;
            var now = DateTimeOffset.UtcNow;
            // 처음은 하루 전부터(이 PC 시계가 조금 틀려도 기준이 서버 시각으로 잡히게), 그다음은 지난 자리에서 3분 겹쳐
            var since = first ? now - FirstBack : (Parse(_mark) ?? now) - Overlap;
            if (since < now - Keep) since = now - Keep;
            var all = new BlogRead();
            // 한 번에 200줄까지 - 잘렸으면 이어 읽는다(처음 기준을 잡을 때 다 읽어야 그 뒤에 지난 소식을 알리지 않는다)
            for (int page = 0; page < 5; page++)
            {
                var read = await Api.BlogSince(Iso(since));
                all.Items.AddRange(read.Items);
                all.Mark = Later(all.Mark, read.Mark);
                all.Truncated = read.Truncated;
                if (!read.Truncated || Parse(read.Mark) is not DateTimeOffset next) break;
                since = next - TimeSpan.FromSeconds(1); // 같은 시각에 걸린 줄은 id 로 거른다
            }
            // 읽는 사이 로그아웃 · 다른 계정이면 Api 가 Stale 로 끊는다 - 여기까지 왔으면 같은 계정
            var fresh = Take(all, first);
            Save();
            return fresh;
        }

        /// <summary>읽은 것을 반영한다(시험용으로 따로) - 처음이면 모두 '알린 것'으로만 두고 빈 목록</summary>
        internal List<BlogItem> Take(BlogRead read, bool first)
        {
            if (read.Mark != null) _mark = Later(_mark, read.Mark);
            else if (first) _mark = Iso(DateTimeOffset.UtcNow - FirstBack);
            var sent = new HashSet<string>(_sent);
            var fresh = read.Items.Where(i => !sent.Contains(i.Id)).GroupBy(i => i.Id).Select(g => g.First()).ToList();
            foreach (var i in fresh) _sent.Add(i.Id);
            if (_sent.Count > KeepSent) _sent.RemoveRange(0, _sent.Count - KeepSent);
            if (first) return new List<BlogItem>();
            // 새것부터 - 같은 시각이면 id 로 정해 둔다
            fresh = fresh.OrderByDescending(i => Parse(i.At) ?? DateTimeOffset.MinValue).ThenBy(i => i.Id, StringComparer.Ordinal).ToList();
            _unseen.InsertRange(0, fresh);
            var floor = DateTimeOffset.UtcNow - Keep;
            _unseen.RemoveAll(i => (Parse(i.At) ?? DateTimeOffset.MinValue) < floor);
            if (_unseen.Count > KeepUnseen) _unseen.RemoveRange(KeepUnseen, _unseen.Count - KeepUnseen);
            return fresh;
        }

        /// <summary>본 것으로 - id 가 없으면 모두(위젯의 종 · 묶음 알림을 눌렀다)</summary>
        public void MarkSeen(IEnumerable<string>? ids = null)
        {
            if (ids == null) _unseen.Clear();
            else
            {
                var set = new HashSet<string>(ids);
                _unseen.RemoveAll(i => set.Contains(i.Id));
            }
            Save();
        }

        /// <summary>시험 · 보기 자료용 - 안 본 소식을 채운다</summary>
        internal void Seed(string uid, string mark, IEnumerable<BlogItem> unseen)
        {
            _uid = uid;
            _mark = mark;
            _unseen.Clear();
            _unseen.AddRange(unseen);
        }

        /* ── 보관 ─────────────────────────────────────── */

        private void Load(string uid)
        {
            if (_uid == uid) return;
            _uid = uid;
            _mark = null;
            _sent.Clear();
            _unseen.Clear();
            if (_scratch) return;
            try
            {
                var raw = Vault.Read(File);
                if (raw == null || !(Json.Parse(raw) is Dictionary<string, object?> d) || d.Str("uid") != uid) return;
                _mark = d.StrOrNull("mark");
                _sent.AddRange(d.StrArr("sent"));
                _unseen.AddRange(Json.Rows(d.TryGetValue("unseen", out var u) ? u : null).Select(BlogItem.From).Where(i => i.Id != ""));
            }
            catch { /* 깨졌으면 처음부터 - 지난 소식을 한꺼번에 알리지 않는다 */ }
        }

        /// <summary>위젯을 켤 때 - 저장해 둔 안 본 소식을 바로 보인다(네트워크 없이)</summary>
        public void Restore(string uid) => Load(uid);

        /// <summary>처음부터 - 다음 확인은 기준만 잡는다(블로그 알림을 다시 켰을 때)</summary>
        public void Reset(string uid)
        {
            _uid = uid;
            _mark = null;
            _sent.Clear();
            _unseen.Clear();
            if (!_scratch) Vault.Delete(File);
        }

        private void Save()
        {
            if (_scratch || _uid == "") return;
            try
            {
                Vault.Write(File, Json.Write(new Dictionary<string, object?>
                {
                    ["uid"] = _uid, ["mark"] = _mark, ["sent"] = _sent.ToArray(),
                    ["unseen"] = _unseen.Select(i => i.ToRow()).ToList(),
                }));
            }
            catch { /* 못 남기면 다음에 켤 때 기준을 다시 잡는다 */ }
        }

        /* ── 고르기(Hub blogNotify.ts 의 activityOf 와 같은 규칙) ─────────── */

        internal readonly struct RawComment
        {
            public readonly string Id, Post, Body, At;
            public readonly string? Parent, Author;
            public RawComment(string id, string post, string? parent, string? author, string body, string at)
            { Id = id; Post = post; Parent = parent; Author = author; Body = body; At = at; }
        }

        internal readonly struct RawLike
        {
            public readonly string Id, Post, Member, At;
            public RawLike(string id, string post, string member, string at) { Id = id; Post = post; Member = member; At = at; }
        }

        /// <summary>
        /// 나에게 온 것만 - 내 글에 남이 단 댓글(comment), 내 댓글에 남이 단 답글(reply, 내 글이어도 답글), 내 글에 남이 한 공감(like).
        /// 지운 댓글 · 내가 한 것은 부르는 쪽(Api)이 이미 뺐다. 글을 못 읽었으면(지움 · 볼 수 없음) 뺀다
        /// </summary>
        internal static List<BlogItem> Pick(string me, IEnumerable<RawComment> comments, IEnumerable<RawLike> likes,
            IReadOnlyDictionary<string, (string Title, string? Author)> posts, ISet<string> myComments)
        {
            var outList = new List<BlogItem>();
            foreach (var c in comments)
            {
                if (c.Author == me) continue;
                bool reply = c.Parent != null && myComments.Contains(c.Parent);
                if (!posts.TryGetValue(c.Post, out var p)) continue;
                if (!reply && p.Author != me) continue;
                outList.Add(new BlogItem
                {
                    Id = "c:" + c.Id, Kind = reply ? "reply" : "comment", Post = c.Post, PostTitle = p.Title,
                    Who = c.Author, Text = c.Body, Comment = c.Id, At = c.At,
                });
            }
            foreach (var l in likes)
            {
                if (l.Member == me || !posts.TryGetValue(l.Post, out var p) || p.Author != me) continue;
                outList.Add(new BlogItem { Id = "l:" + l.Id, Kind = "like", Post = l.Post, PostTitle = p.Title, Who = l.Member, At = l.At });
            }
            return outList;
        }

        /* ── 알림 글 ─────────────────────────────────── */

        public static string Clip(string s, int n)
        {
            var v = string.Join(" ", (s ?? "").Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries));
            return v.Length > n ? v.Substring(0, n - 1) + "…" : v;
        }

        /// <summary>알림 제목 - Hub 의 윈도우 알림과 같은 말</summary>
        public static string Title(BlogItem a, string name) => a.Kind switch
        {
            "like" => $"{name} 님이 내 글에 공감했습니다",
            "reply" => $"{name} 님이 내 댓글에 답글을 남겼습니다",
            _ => $"{name} 님이 내 글에 댓글을 남겼습니다",
        };

        /// <summary>한 줄 - 묶음 알림 · 툴팁</summary>
        public static string Line(BlogItem a, string name)
        {
            var t = $"‘{Clip(a.PostTitle, 40)}’";
            return a.Kind switch
            {
                "like" => $"{name} 님이 {t} 글에 공감했습니다",
                "reply" => $"{name} 님이 {t} 글의 내 댓글에 답글을 남겼습니다",
                _ => $"{name} 님이 {t} 글에 댓글을 남겼습니다",
            };
        }

        /* ── 시각 ─────────────────────────────────────── */

        public static DateTimeOffset? Parse(string? s) =>
            DateTimeOffset.TryParse(s ?? "", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var v) ? v : (DateTimeOffset?)null;

        /// <summary>Postgres 가 읽는 꼴(UTC, 마이크로초까지)</summary>
        public static string Iso(DateTimeOffset t) => t.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.ffffff'Z'", CultureInfo.InvariantCulture);

        /// <summary>둘 가운데 늦은 시각(읽을 수 없는 것은 버린다)</summary>
        public static string? Later(string? a, string? b)
        {
            var x = Parse(a);
            var y = Parse(b);
            if (y == null) return x == null ? null : a;
            if (x == null) return b;
            return y > x ? b : a;
        }

        /// <summary>둘 가운데 이른 시각(읽을 수 없는 것은 버린다)</summary>
        public static string? Earlier(string? a, string? b)
        {
            var x = Parse(a);
            var y = Parse(b);
            if (y == null) return x == null ? null : a;
            if (x == null) return b;
            return y < x ? b : a;
        }

        /// <summary>PostgREST in.(…) 에 넣어도 되는 id(uuid 꼴)</summary>
        public static bool IsId(string s) => Guid.TryParse(s, out _);

        /* ── 점검(--portable --blog-test) - 네트워크 · 보관 파일 없이 규칙만, 결과는 log.txt ─────── */

        internal static bool SelfTest()
        {
            int pass = 0, fail = 0;
            void Ok(string name, bool cond, string extra = "")
            {
                if (cond) pass++; else fail++;
                Program.Log($"blogtest {(cond ? "PASS" : "FAIL")} {name}{(extra != "" ? " - " + extra : "")}");
            }
            try
            {
                const string me = "me";
                var posts = new Dictionary<string, (string Title, string? Author)>
                {
                    ["P1"] = ("내 글", me), ["P2"] = ("남의 글", "u9"),
                };
                var mine = new HashSet<string> { "C0" };
                var now = DateTimeOffset.UtcNow;
                string T(int min) => Iso(now.AddMinutes(min));
                var comments = new[]
                {
                    new RawComment("c1", "P1", null, "u1", "내 글에 댓글", T(-5)),
                    new RawComment("c2", "P2", "C0", "u1", "남의 글에서 내 댓글에 답글", T(-4)),
                    new RawComment("c3", "P2", "CX", "u1", "남의 글 남의 댓글에 답글", T(-3)),
                    new RawComment("c4", "P1", null, me, "내가 쓴 댓글", T(-3)),
                    new RawComment("c5", "P1", "C0", "u2", "내 글 내 댓글에 답글", T(-2)),
                    new RawComment("c6", "P9", null, "u1", "못 읽은 글", T(-2)),
                    new RawComment("c7", "P1", null, null, "쓴이 지워진 댓글", T(-1)),
                };
                var likes = new[]
                {
                    new RawLike("P1:u1", "P1", "u1", T(-5)), new RawLike("P2:u1", "P2", "u1", T(-4)), new RawLike("P1:me", "P1", me, T(-3)),
                };
                var got = Pick(me, comments, likes, posts, mine);
                string Ids(IEnumerable<BlogItem> xs) => string.Join(",", xs.Select(x => x.Id + "/" + x.Kind));
                Ok("나에게 온 것만 고름", Ids(got) == "c:c1/comment,c:c2/reply,c:c5/reply,c:c7/comment,l:P1:u1/like", Ids(got));
                Ok("댓글 자리 · 글 제목", got[0].Comment == "c1" && got[0].PostTitle == "내 글" && got[1].PostTitle == "남의 글");

                var w = new BlogWatch(scratch: true);
                w._uid = me;
                var first = w.Take(new BlogRead { Items = got, Mark = T(-1) }, first: true);
                Ok("처음에는 알리지 않음", first.Count == 0 && w.Unseen.Count == 0);
                Ok("처음 기준 = 서버 시각", w._mark == T(-1), w._mark ?? "null");
                var again = w.Take(new BlogRead { Items = got, Mark = T(-1) }, first: false);
                Ok("이미 알린 것은 다시 안 알림(3분 겹쳐 읽기)", again.Count == 0);
                var n1 = new BlogItem { Id = "c:n1", Kind = "comment", Post = "P1", PostTitle = "내 글", Who = "u3", Text = "새 댓글", Comment = "n1", At = T(1) };
                var n2 = new BlogItem { Id = "l:P1:u3", Kind = "like", Post = "P1", PostTitle = "내 글", Who = "u3", At = T(2) };
                var fresh = w.Take(new BlogRead { Items = new List<BlogItem>(got) { n1, n2, n1 }, Mark = T(2) }, first: false);
                Ok("새것만 · 같은 것 하나로 · 새것부터", Ids(fresh) == "l:P1:u3/like,c:n1/comment", Ids(fresh));
                Ok("안 본 소식에 들어감", Ids(w.Unseen) == "l:P1:u3/like,c:n1/comment");
                Ok("읽은 자리가 앞으로", w._mark == T(2));
                w.Take(new BlogRead { Items = new List<BlogItem>(), Mark = T(-30) }, first: false);
                Ok("읽은 자리는 뒤로 가지 않음", w._mark == T(2));
                var w2 = new BlogWatch(scratch: true);
                w2._uid = me;
                w2.Take(new BlogRead(), first: true);
                Ok("처음에 새 줄이 없으면 하루 전을 기준으로", Parse(w2._mark) is DateTimeOffset m2 && Math.Abs((now - m2 - FirstBack).TotalMinutes) < 2, w2._mark ?? "null");
                w.MarkSeen(new[] { "c:n1" });
                Ok("하나만 본 것으로", Ids(w.Unseen) == "l:P1:u3/like");
                w.MarkSeen();
                Ok("모두 본 것으로", w.Unseen.Count == 0);
                var many = Enumerable.Range(0, 70).Select(i => new BlogItem { Id = "c:m" + i, Kind = "comment", Post = "P1", PostTitle = "내 글", At = T(10 + i) }).ToList();
                w.Take(new BlogRead { Items = many, Mark = T(80) }, first: false);
                Ok("안 본 소식은 50건까지(새것부터)", w.Unseen.Count == 50 && w.Unseen[0].Id == "c:m69", w.Unseen.Count + " " + w.Unseen[0].Id);
                var old = new BlogItem { Id = "c:old", Kind = "comment", Post = "P1", At = Iso(now.AddDays(-31)) };
                w.Take(new BlogRead { Items = new List<BlogItem> { old }, Mark = T(80) }, first: false);
                Ok("30일 지난 것은 뺌", w.Unseen.All(i => i.Id != "c:old"));

                var row = BlogItem.From(n1.ToRow());
                Ok("보관 모양 왕복", row.Id == n1.Id && row.Kind == n1.Kind && row.Post == n1.Post && row.Who == n1.Who && row.Text == n1.Text && row.Comment == n1.Comment && row.At == n1.At);
                Ok("서버 시각 읽기(+00:00 · 마이크로초)", Parse("2026-12-18T01:02:03.123456+00:00") == new DateTimeOffset(2026, 12, 18, 1, 2, 3, TimeSpan.Zero).AddTicks(1234560));
                Ok("Postgres 꼴로 쓰기", Iso(new DateTimeOffset(2026, 12, 18, 10, 2, 3, TimeSpan.FromHours(9)).AddTicks(1234567)) == "2026-12-18T01:02:03.123456Z");
                Ok("늦은 · 이른 시각", Later("2026-12-18T01:00:00+00:00", "2026-12-18T09:30:00+09:00") == "2026-12-18T01:00:00+00:00"
                    && Later("2026-12-18T01:00:00+00:00", "2026-12-18T10:30:00+09:00") == "2026-12-18T10:30:00+09:00"
                    && Later("2026-12-18T01:00:00+00:00", "2026-12-18T01:00:01Z") == "2026-12-18T01:00:01Z"
                    && Earlier("2026-12-18T01:00:00+00:00", "2026-12-18T01:00:01Z") == "2026-12-18T01:00:00+00:00"
                    && Later(null, "x") == null && Later("2026-12-18T01:00:00Z", null) == "2026-12-18T01:00:00Z");
                Ok("글 줄이기", Clip("  가  나\n다 ", 10) == "가 나 다" && Clip("123456789012", 10) == "123456789…");
                Ok("알림 제목", Title(n1, "개발 2") == "개발 2 님이 내 글에 댓글을 남겼습니다"
                    && Title(n2, "개발 2") == "개발 2 님이 내 글에 공감했습니다"
                    && Title(got[1], "개발 2") == "개발 2 님이 내 댓글에 답글을 남겼습니다");
                Ok("묶음 한 줄", Line(got[1], "개발 2") == "개발 2 님이 ‘남의 글’ 글의 내 댓글에 답글을 남겼습니다");
                Ok("id 꼴", IsId("0b0f5f5e-3c1e-4c39-9c55-2b1d2f0f7d11") && !IsId("1),author.eq.x") && !IsId(""));
            }
            catch (Exception e)
            {
                Ok("예외 없음", false, e.ToString());
            }
            Program.Log($"blogtest {pass}/{pass + fail} passed");
            return fail == 0;
        }
    }
}
