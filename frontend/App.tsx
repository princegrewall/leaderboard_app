import React, {
  useEffect,
  useMemo,
  useState,
  useRef,
  useCallback,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Platform,
} from "react-native";

type RankedUser = {
  globalRank: number;
  username: string;
  rating: number;
};

const API_URL = "https://leaderboard-app-wx2k.onrender.com";

type Tab = "leaderboard" | "search";

export default function App() {
  const [activeTab, setActiveTab] = useState<Tab>("leaderboard");

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" />
      <View style={styles.container}>
        <Text style={styles.title}>Global Leaderboard</Text>
        <Text style={styles.subtitle}>
          Live ranks • Tie-aware • Fast search
        </Text>

        <View style={styles.tabRow}>
          <TabButton
            label="Leaderboard"
            active={activeTab === "leaderboard"}
            onPress={() => setActiveTab("leaderboard")}
          />
          <TabButton
            label="User Search"
            active={activeTab === "search"}
            onPress={() => setActiveTab("search")}
          />
        </View>

        {activeTab === "leaderboard" ? <LeaderboardScreen /> : <SearchScreen />}
      </View>
    </SafeAreaView>
  );
}

function TabButton({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      style={[styles.tabButton, active && styles.tabButtonActive]}
      onPress={onPress}
    >
      <Text
        style={[styles.tabButtonText, active && styles.tabButtonTextActive]}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}

function LeaderboardScreen() {
  const [data, setData] = useState<RankedUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalUsers, setTotalUsers] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const pageSize = 100;
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const totalPages = Math.ceil(totalUsers / pageSize) || 1;

  const fetchPage = async (page: number) => {
    if (loading) return;
    setLoading(true);
    try {
      const offset = (page - 1) * pageSize;
      const resp = await fetch(
        `${API_URL}/leaderboard?offset=${offset}&limit=${pageSize}`,
      );
      const json: RankedUser[] = await resp.json();
      setData(json);
      const statsResp = await fetch(`${API_URL}/stats`);
      const stats = await statsResp.json();
      setTotalUsers(stats.totalUsers ?? json.length);
    } catch (e) {
      console.error("Error fetching leaderboard", e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const autoFetch = useCallback(async () => {
    try {
      const offset = (currentPage - 1) * pageSize;
      const resp = await fetch(
        `${API_URL}/leaderboard?offset=${offset}&limit=${pageSize}`,
      );
      const json: RankedUser[] = await resp.json();
      setData(json);
      const statsResp = await fetch(`${API_URL}/stats`);
      const stats = await statsResp.json();
      setTotalUsers(stats.totalUsers ?? json.length);
    } catch (e) {
      console.error("Error auto-fetching leaderboard", e);
    }
  }, [currentPage]);

  useEffect(() => {
    fetchPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const loadStats = async () => {
      try {
        const statsResp = await fetch(`${API_URL}/stats`);
        const stats = await statsResp.json();
        setTotalUsers(stats.totalUsers ?? 0);
      } catch (e) {
        console.error("Error fetching stats", e);
      }
    };

    loadStats();
  }, []);

  useEffect(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    if (autoRefresh) {
      autoFetch();
      intervalRef.current = setInterval(() => {
        autoFetch();
      }, 2000);
    }

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [autoRefresh, autoFetch]);

  const toggleLiveUpdates = async () => {
    const nextEnabled = !autoRefresh;
    try {
      await fetch(`${API_URL}/admin/updates?enabled=${nextEnabled}`, {
        method: "POST",
      });
    } catch (e) {
      console.error("Failed to toggle live updates", e);
    }
    setAutoRefresh(nextEnabled);
  };

  const goToPage = (page: number) => {
    if (page < 1 || page > totalPages || loading) return;
    setCurrentPage(page);
    fetchPage(page);
  };

  const handleRefresh = () => {
    setRefreshing(true);
    fetchPage(currentPage);
  };

  const keyExtractor = (item: RankedUser, index: number) =>
    `${item.globalRank}-${item.username}-${index}`;

  const renderItem = ({ item, index }: { item: RankedUser; index: number }) => (
    <View style={[styles.row, index % 2 === 1 && styles.rowAlt]}>
      <Text style={[styles.cell, styles.rankCol]}>{item.globalRank}</Text>
      <Text style={[styles.cell, styles.usernameCol]}>{item.username}</Text>
      <Text style={[styles.cell, styles.ratingCol]}>{item.rating}</Text>
    </View>
  );

  const statusText = loading
    ? "Loading live ranks..."
    : `Page ${currentPage} of ${totalPages} · ${totalUsers} users`;

  return (
    <View style={styles.content}>
      <View style={styles.infoRow}>
        <View style={styles.infoPill}>
          <Text style={styles.infoText}>
            Live updates {autoRefresh ? "enabled" : "disabled"}
          </Text>
        </View>
        <TouchableOpacity
          style={[
            styles.toggleButton,
            autoRefresh && styles.toggleButtonActive,
          ]}
          onPress={toggleLiveUpdates}
        >
          <Text
            style={[
              styles.toggleButtonText,
              autoRefresh && styles.toggleButtonTextActive,
            ]}
          >
            Live updates {autoRefresh ? "On" : "Off"}
          </Text>
        </TouchableOpacity>
        <Text style={styles.infoCaption}>{statusText}</Text>
      </View>
      <HeaderRow />
      <FlatList
        data={data}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        refreshing={refreshing}
        onRefresh={handleRefresh}
        ListEmptyComponent={
          <Text style={styles.emptyText}>No users loaded yet.</Text>
        }
        ListFooterComponent={
          loading ? <ActivityIndicator style={{ marginVertical: 12 }} /> : null
        }
      />
      <View style={styles.paginationRow}>
        <TouchableOpacity
          style={[
            styles.pageButton,
            currentPage === 1 && styles.pageButtonDisabled,
          ]}
          onPress={() => goToPage(1)}
          disabled={currentPage === 1}
        >
          <Text style={styles.pageButtonText}>«</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.pageButton,
            currentPage === 1 && styles.pageButtonDisabled,
          ]}
          onPress={() => goToPage(currentPage - 1)}
          disabled={currentPage === 1}
        >
          <Text style={styles.pageButtonText}>‹</Text>
        </TouchableOpacity>
        <View style={styles.pageInfo}>
          <Text style={styles.pageInfoText}>
            {currentPage} / {totalPages}
          </Text>
        </View>
        <TouchableOpacity
          style={[
            styles.pageButton,
            currentPage === totalPages && styles.pageButtonDisabled,
          ]}
          onPress={() => goToPage(currentPage + 1)}
          disabled={currentPage === totalPages}
        >
          <Text style={styles.pageButtonText}>›</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.pageButton,
            currentPage === totalPages && styles.pageButtonDisabled,
          ]}
          onPress={() => goToPage(totalPages)}
          disabled={currentPage === totalPages}
        >
          <Text style={styles.pageButtonText}>»</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function SearchScreen() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<RankedUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const debouncedQueryRef = useRef(debouncedQuery);

  // Keep ref in sync
  useEffect(() => {
    debouncedQueryRef.current = debouncedQuery;
  }, [debouncedQuery]);

  // Debounce the search input so typing feels instant.
  useEffect(() => {
    const handle = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 250);
    return () => clearTimeout(handle);
  }, [query]);

  const runSearch = async () => {
    if (!debouncedQuery) {
      setResults([]);
      return;
    }
    setLoading(true);
    try {
      const resp = await fetch(
        `${API_URL}/search?query=${encodeURIComponent(debouncedQuery)}`,
      );
      const json: RankedUser[] = await resp.json();
      setResults(json);
    } catch (e) {
      console.error("Search error", e);
    } finally {
      setLoading(false);
    }
  };

  const autoSearch = useCallback(async () => {
    const q = debouncedQueryRef.current;
    if (!q) return;
    try {
      const resp = await fetch(
        `${API_URL}/search?query=${encodeURIComponent(q)}`,
      );
      const json: RankedUser[] = await resp.json();
      setResults(json);
    } catch (e) {
      console.error("Auto search error", e);
    }
  }, []);

  useEffect(() => {
    runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery]);

  useEffect(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    if (autoRefresh && debouncedQuery) {
      autoSearch();
      intervalRef.current = setInterval(() => {
        autoSearch();
      }, 2000);
    }

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [autoRefresh, debouncedQuery, autoSearch]);

  const toggleLiveUpdates = async () => {
    const nextEnabled = !autoRefresh;
    try {
      await fetch(`${API_URL}/admin/updates?enabled=${nextEnabled}`, {
        method: "POST",
      });
    } catch (e) {
      console.error("Failed to toggle live updates", e);
    }
    setAutoRefresh(nextEnabled);
  };

  const keyExtractor = (item: RankedUser, index: number) =>
    `${item.globalRank}-${item.username}-${index}`;

  const renderItem = ({ item, index }: { item: RankedUser; index: number }) => (
    <View style={[styles.row, index % 2 === 1 && styles.rowAlt]}>
      <Text style={[styles.cell, styles.rankCol]}>{item.globalRank}</Text>
      <Text style={[styles.cell, styles.usernameCol]}>{item.username}</Text>
      <Text style={[styles.cell, styles.ratingCol]}>{item.rating}</Text>
    </View>
  );

  const placeholder = useMemo(
    () =>
      Platform.OS === "web"
        ? "Search by username (e.g. rahul)"
        : "Search by username",
    [],
  );

  return (
    <View style={styles.content}>
      <View style={styles.infoRow}>
        <View style={styles.infoPill}>
          <Text style={styles.infoText}>Instant search</Text>
        </View>
        <TouchableOpacity
          style={[
            styles.toggleButton,
            autoRefresh && styles.toggleButtonActive,
          ]}
          onPress={toggleLiveUpdates}
        >
          <Text
            style={[
              styles.toggleButtonText,
              autoRefresh && styles.toggleButtonTextActive,
            ]}
          >
            Live updates {autoRefresh ? "On" : "Off"}
          </Text>
        </TouchableOpacity>
        <Text style={styles.infoCaption}>
          {debouncedQuery
            ? `Results: ${results.length}`
            : "Type a username to search"}
        </Text>
      </View>
      <View style={styles.searchBar}>
        <Text style={styles.searchIcon}>🔍</Text>
        <TextInput
          style={styles.searchInput}
          placeholder={placeholder}
          value={query}
          onChangeText={setQuery}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
      </View>
      {loading && <ActivityIndicator style={{ marginBottom: 8 }} />}
      <HeaderRow />
      <FlatList
        data={results}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          debouncedQuery ? (
            <Text style={styles.emptyText}>No matching users found.</Text>
          ) : (
            <Text style={styles.emptyText}>Search results appear here.</Text>
          )
        }
      />
    </View>
  );
}

function HeaderRow() {
  return (
    <View style={[styles.row, styles.headerRow]}>
      <Text style={[styles.headerCell, styles.rankCol]}>Global Rank</Text>
      <Text style={[styles.headerCell, styles.usernameCol]}>Username</Text>
      <Text style={[styles.headerCell, styles.ratingCol]}>Rating</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#0f172a",
  },
  container: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 8,
    backgroundColor: "#020617",
  },
  title: {
    fontSize: 24,
    fontWeight: "700",
    color: "#e5e7eb",
    marginBottom: 16,
    textAlign: "center",
  },
  subtitle: {
    color: "#94a3b8",
    textAlign: "center",
    fontSize: 13,
    marginBottom: 16,
  },
  tabRow: {
    flexDirection: "row",
    borderRadius: 999,
    backgroundColor: "#020617",
    padding: 2,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: "#1f2937",
  },
  tabButton: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 999,
    alignItems: "center",
  },
  tabButtonActive: {
    backgroundColor: "#0ea5e9",
  },
  tabButtonText: {
    color: "#9ca3af",
    fontWeight: "600",
  },
  tabButtonTextActive: {
    color: "#0b1120",
  },
  content: {
    flex: 1,
    backgroundColor: "#0b1224",
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: "#1f2937",
  },
  headerRow: {
    borderBottomWidth: 1,
    borderBottomColor: "#1f2937",
    marginBottom: 4,
  },
  infoRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
    flexWrap: "wrap",
  },
  infoPill: {
    backgroundColor: "#0f172a",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: "#1f2937",
    marginRight: 8,
    marginBottom: 4,
  },
  infoText: {
    color: "#38bdf8",
    fontWeight: "600",
    fontSize: 12,
  },
  infoCaption: {
    color: "#94a3b8",
    fontSize: 12,
    flexShrink: 1,
  },
  toggleButton: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: "#1f2937",
    backgroundColor: "#0f172a",
    marginRight: 8,
    marginBottom: 4,
  },
  toggleButtonActive: {
    backgroundColor: "#38bdf8",
  },
  toggleButtonText: {
    fontSize: 12,
    color: "#cbd5f5",
    fontWeight: "600",
  },
  toggleButtonTextActive: {
    color: "#0b1120",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#0f172a",
  },
  rowAlt: {
    backgroundColor: "#0a1020",
  },
  headerCell: {
    fontWeight: "600",
    color: "#9ca3af",
  },
  cell: {
    color: "#e5e7eb",
    fontSize: 14,
  },
  rankCol: {
    width: 90,
  },
  usernameCol: {
    flex: 1,
  },
  ratingCol: {
    width: 80,
    textAlign: "right",
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#020617",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#1f2937",
  },
  searchIcon: {
    fontSize: 14,
    color: "#94a3b8",
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    color: "#e5e7eb",
    paddingVertical: 6,
  },
  emptyText: {
    color: "#64748b",
    fontSize: 13,
    textAlign: "center",
    paddingVertical: 16,
  },
  paginationRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: "#1f2937",
    marginTop: 8,
  },
  pageButton: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: "#0f172a",
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 4,
    borderWidth: 1,
    borderColor: "#1f2937",
  },
  pageButtonDisabled: {
    opacity: 0.4,
  },
  pageButtonText: {
    color: "#e5e7eb",
    fontSize: 16,
    fontWeight: "600",
  },
  pageInfo: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: "#0ea5e9",
    borderRadius: 8,
    marginHorizontal: 8,
  },
  pageInfoText: {
    color: "#0b1120",
    fontSize: 14,
    fontWeight: "600",
  },
});
