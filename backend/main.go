package main

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// User represents a player in the system.
type User struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	Rating   int    `json:"rating"`
}

// RankedUser includes global rank information for a user.
type RankedUser struct {
	GlobalRank int    `json:"globalRank"`
	Username   string `json:"username"`
	Rating     int    `json:"rating"`
}

// LeaderboardState holds the snapshot of users and their ranks.
type LeaderboardState struct {
	Users       []User
	RankByID    map[int64]int // userID -> rank
	LastUpdated time.Time
}

type Store struct {
	mu    sync.RWMutex
	state LeaderboardState
}

var store = &Store{}
var updatesEnabled atomic.Bool
var updatesInterval time.Duration
var updatesCount int
var updatesDelta int
var updatesWindow int

func main() {
	rand.Seed(time.Now().UnixNano())

	// Initialize from a local seed file if present; otherwise generate demo users.
	//
	// To use "random entries from the internet":
	// - Download a CSV/JSON of users and place it at: backend/data/users.csv or backend/data/users.json
	// - Or set: SEED_FILE=/absolute/path/to/users.csv (or .json)
	users, err := loadUsersFromSeedFile()
	if err != nil {
		log.Println("Seed load skipped:", err)
		users = generateDemoUsers(10000)
	}
	store.ReplaceWith(users)

	updatesInterval = time.Duration(parseIntEnv("UPDATE_INTERVAL_MS", 1000)) * time.Millisecond
	updatesCount = parseIntEnv("UPDATE_COUNT", 50)
	updatesDelta = parseIntEnv("UPDATE_DELTA", 300)
	updatesWindow = parseIntEnv("UPDATE_WINDOW", 100)
	updatesEnabled.Store(parseBoolEnv("UPDATE_ENABLED", false))
	startRandomUpdates(updatesInterval, updatesCount, updatesDelta)

	http.HandleFunc("/health", withCORS(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}))

	http.HandleFunc("/leaderboard", withCORS(leaderboardHandler))
	http.HandleFunc("/search", withCORS(searchHandler))
	http.HandleFunc("/stats", withCORS(statsHandler))
	http.HandleFunc("/admin/updates", withCORS(adminUpdatesHandler))
	http.HandleFunc("/admin/reload", withCORS(adminReloadHandler))

	log.Println("Server listening on :8080")
	if err := http.ListenAndServe(":8080", nil); err != nil {
		log.Fatal(err)
	}
}

// ReplaceWith swaps in a new snapshot of users, recomputing ranks.
func (s *Store) ReplaceWith(users []User) {
	sort.Slice(users, func(i, j int) bool {
		// Higher rating first. If equal rating, stable order by username.
		if users[i].Rating == users[j].Rating {
			return users[i].Username < users[j].Username
		}
		return users[i].Rating > users[j].Rating
	})

	rankByID := make(map[int64]int, len(users))
	prevRating := -1
	rank := 0
	for idx, u := range users {
		if u.Rating != prevRating {
			// New rating bucket: rank is 1-based index in the sorted slice.
			rank = idx + 1
			prevRating = u.Rating
		}
		rankByID[u.ID] = rank
	}

	s.mu.Lock()
	s.state = LeaderboardState{
		Users:       users,
		RankByID:    rankByID,
		LastUpdated: time.Now(),
	}
	s.mu.Unlock()
}

// Snapshot returns a copy of the current leaderboard state.
func (s *Store) Snapshot() LeaderboardState {
	s.mu.RLock()
	defer s.mu.RUnlock()

	usersCopy := make([]User, len(s.state.Users))
	copy(usersCopy, s.state.Users)

	rankCopy := make(map[int64]int, len(s.state.RankByID))
	for k, v := range s.state.RankByID {
		rankCopy[k] = v
	}

	return LeaderboardState{
		Users:       usersCopy,
		RankByID:    rankCopy,
		LastUpdated: s.state.LastUpdated,
	}
}

// leaderboardHandler returns a paginated leaderboard.
// GET /leaderboard?offset=0&limit=50
func leaderboardHandler(w http.ResponseWriter, r *http.Request) {
	state := store.Snapshot()

	offset := parseIntQuery(r, "offset", 0)
	limit := parseIntQuery(r, "limit", 50)
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}

	if offset >= len(state.Users) {
		writeJSON(w, http.StatusOK, []RankedUser{})
		return
	}

	end := offset + limit
	if end > len(state.Users) {
		end = len(state.Users)
	}

	result := make([]RankedUser, end-offset)
	for i, u := range state.Users[offset:end] {
		result[i] = RankedUser{
			GlobalRank: state.RankByID[u.ID],
			Username:   u.Username,
			Rating:     u.Rating,
		}
	}

	writeJSON(w, http.StatusOK, result)
}

// searchHandler looks up users by case-insensitive substring match on username
// and returns their live global ranks.
// GET /search?query=rahul
func searchHandler(w http.ResponseWriter, r *http.Request) {
	state := store.Snapshot()
	query := strings.TrimSpace(r.URL.Query().Get("query"))
	if query == "" {
		writeJSON(w, http.StatusOK, []RankedUser{})
		return
	}

	qLower := strings.ToLower(query)
	matches := make([]RankedUser, 0, 32)
	for _, u := range state.Users {
		if strings.Contains(strings.ToLower(u.Username), qLower) {
			matches = append(matches, RankedUser{
				GlobalRank: state.RankByID[u.ID],
				Username:   u.Username,
				Rating:     u.Rating,
			})
		}
	}

	// Already in leaderboard order due to state.Users being sorted.
	writeJSON(w, http.StatusOK, matches)
}

// statsHandler returns leaderboard metadata for pagination.
// GET /stats
func statsHandler(w http.ResponseWriter, r *http.Request) {
	state := store.Snapshot()
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"totalUsers":  len(state.Users),
		"lastUpdated": state.LastUpdated,
	})
}

// generateDemoUsers creates n random demo users with ratings in [100, 5000].
func generateDemoUsers(n int) []User {
	users := make([]User, n)
	for i := 0; i < n; i++ {
		id := int64(i + 1)
		rating := 100 + rand.Intn(5000-100+1)
		username := "user_" + strconv.Itoa(i+1)
		users[i] = User{
			ID:       id,
			Username: username,
			Rating:   rating,
		}
	}

	// Add a few Rahul examples for your sample queries.
	extras := []User{
		{ID: int64(n + 1), Username: "rahul", Rating: 4600},
		{ID: int64(n + 2), Username: "rahul_burman", Rating: 3900},
		{ID: int64(n + 3), Username: "rahul_mathur", Rating: 3900},
		{ID: int64(n + 4), Username: "rahul_kumar", Rating: 1234},
	}
	users = append(users, extras...)

	return users
}

func parseIntQuery(r *http.Request, key string, def int) int {
	valStr := r.URL.Query().Get(key)
	if valStr == "" {
		return def
	}
	v, err := strconv.Atoi(valStr)
	if err != nil {
		return def
	}
	return v
}

func parseIntEnv(key string, def int) int {
	valStr := strings.TrimSpace(os.Getenv(key))
	if valStr == "" {
		return def
	}
	v, err := strconv.Atoi(valStr)
	if err != nil {
		return def
	}
	return v
}

func parseBoolEnv(key string, def bool) bool {
	valStr := strings.TrimSpace(os.Getenv(key))
	if valStr == "" {
		return def
	}
	valStr = strings.ToLower(valStr)
	return valStr == "1" || valStr == "true" || valStr == "yes" || valStr == "y"
}

func parseBoolQuery(r *http.Request, key string, def bool) bool {
	valStr := strings.TrimSpace(r.URL.Query().Get(key))
	if valStr == "" {
		return def
	}
	valStr = strings.ToLower(valStr)
	return valStr == "1" || valStr == "true" || valStr == "yes" || valStr == "y"
}

func startRandomUpdates(interval time.Duration, updateCount int, maxDelta int) {
	if interval <= 0 || updateCount <= 0 || maxDelta <= 0 {
		return
	}

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for range ticker.C {
			if !updatesEnabled.Load() {
				continue
			}
			applyRandomUpdates(updateCount, maxDelta)
		}
	}()
}

func applyRandomUpdates(updateCount int, maxDelta int) {
	state := store.Snapshot()
	if len(state.Users) == 0 {
		return
	}

	window := len(state.Users)
	if updatesWindow > 0 && updatesWindow < window {
		window = updatesWindow
	}

	count := updateCount
	if count > window {
		count = window
	}
	if count <= 0 {
		return
	}

	// Ensure at least one visible change in the first page for demos.
	firstPage := minInt(50, window)
	if firstPage > 0 {
		idx := rand.Intn(firstPage)
		deltaMagnitude := maxDelta
		if deltaMagnitude < 1 {
			deltaMagnitude = 1
		}
		delta := rand.Intn(deltaMagnitude) + 1
		if rand.Intn(2) == 0 {
			delta = -delta
		}
		state.Users[idx].Rating = clampRating(state.Users[idx].Rating + delta)
		count--
	}

	for i := 0; i < count; i++ {
		idx := rand.Intn(window)
		delta := rand.Intn(maxDelta*2+1) - maxDelta
		state.Users[idx].Rating = clampRating(state.Users[idx].Rating + delta)
	}

	store.ReplaceWith(state.Users)
}

func minInt(a int, b int) int {
	if a < b {
		return a
	}
	return b
}

func adminUpdatesHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	enabled := parseBoolQuery(r, "enabled", updatesEnabled.Load())
	updatesEnabled.Store(enabled)

	if enabled {
		applyRandomUpdates(updatesCount, updatesDelta)
	} else {
		users, err := loadUsersFromSeedFile()
		if err != nil {
			users = generateDemoUsers(10000)
		}
		store.ReplaceWith(users)
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"enabled":     enabled,
		"lastUpdated": store.Snapshot().LastUpdated,
	})
}

func adminReloadHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	users, err := loadUsersFromSeedFile()
	if err != nil {
		users = generateDemoUsers(10000)
	}
	store.ReplaceWith(users)

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"reloaded":    true,
		"lastUpdated": store.Snapshot().LastUpdated,
	})
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Println("writeJSON error:", err)
	}
}

func withCORS(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// Allow Expo web/dev servers and local development.
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next(w, r)
	}
}

// loadUsersFromSeedFile tries, in order:
// 1) SEED_FILE env var (absolute path recommended)
// 2) backend/data/users.json
// 3) backend/data/users.csv
//
// CSV format expected (header row allowed):
// username,rating
// rahul,4600
//
// JSON format expected:
// [{"username":"rahul","rating":4600}, ...]
//
// Note: we IGNORE any "rank" column from external datasets because rank must be computed
// from rating with tie-handling rules.
func loadUsersFromSeedFile() ([]User, error) {
	seedPath := strings.TrimSpace(os.Getenv("SEED_FILE"))
	if seedPath == "" {
		// Try defaults under backend/data/
		if p, ok := firstExistingFile(
			filepath.Join("data", "users.json"),
			filepath.Join("data", "users.csv"),
		); ok {
			seedPath = p
		}
	}
	if seedPath == "" {
		return nil, errors.New("no seed file found (set SEED_FILE or add backend/data/users.json|csv)")
	}

	ext := strings.ToLower(filepath.Ext(seedPath))
	switch ext {
	case ".json":
		return loadUsersFromJSON(seedPath)
	case ".csv":
		return loadUsersFromCSV(seedPath)
	default:
		return nil, fmt.Errorf("unsupported seed file extension: %s", ext)
	}
}

func firstExistingFile(paths ...string) (string, bool) {
	for _, p := range paths {
		if _, err := os.Stat(p); err == nil {
			return p, true
		}
	}
	return "", false
}

type seedRow struct {
	Username string `json:"username"`
	Rating   int    `json:"rating"`
}

func loadUsersFromJSON(path string) ([]User, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var rows []seedRow
	if err := json.Unmarshal(b, &rows); err != nil {
		return nil, err
	}
	return rowsToUsers(rows), nil
}

func loadUsersFromCSV(path string) ([]User, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	r := csv.NewReader(f)
	records, err := r.ReadAll()
	if err != nil {
		return nil, err
	}
	if len(records) == 0 {
		return nil, errors.New("csv is empty")
	}

	start := 0
	// If header present, skip it.
	if len(records[0]) >= 2 && strings.EqualFold(strings.TrimSpace(records[0][0]), "username") {
		start = 1
	}

	rows := make([]seedRow, 0, len(records)-start)
	for i := start; i < len(records); i++ {
		rec := records[i]
		if len(rec) < 2 {
			continue
		}
		u := strings.TrimSpace(rec[0])
		if u == "" {
			continue
		}
		rating, err := strconv.Atoi(strings.TrimSpace(rec[1]))
		if err != nil {
			continue
		}
		rows = append(rows, seedRow{Username: u, Rating: clampRating(rating)})
	}
	if len(rows) == 0 {
		return nil, errors.New("no valid rows found in csv")
	}
	return rowsToUsers(rows), nil
}

func rowsToUsers(rows []seedRow) []User {
	users := make([]User, 0, len(rows))
	seen := make(map[string]struct{}, len(rows))
	var id int64 = 1
	for _, row := range rows {
		username := strings.TrimSpace(row.Username)
		if username == "" {
			continue
		}
		// Deduplicate usernames to keep things sane for search.
		key := strings.ToLower(username)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		users = append(users, User{
			ID:       id,
			Username: username,
			Rating:   clampRating(row.Rating),
		})
		id++
	}
	return users
}

func clampRating(r int) int {
	if r < 100 {
		return 100
	}
	if r > 5000 {
		return 5000
	}
	return r
}
