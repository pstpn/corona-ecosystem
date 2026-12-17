package main

import (
	"database/sql"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// A query can run on a database connection or inside a transaction.
type reader interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

func optional(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

func rows(q reader, query string, args ...any) ([]obj, error) {
	data, err := q.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = data.Close() }()
	cols, err := data.Columns()
	if err != nil {
		return nil, err
	}
	items := []obj{}
	vals := make([]any, len(cols))
	dest := make([]any, len(cols))
	for i := range vals {
		dest[i] = &vals[i]
	}
	for data.Next() {
		if err = data.Scan(dest...); err != nil {
			return nil, err
		}
		item := make(obj, len(cols))
		for i, k := range cols {
			item[k] = vals[i]
		}
		items = append(items, item)
	}
	return items, data.Err()
}

func one(q reader, query string, args ...any) (obj, error) {
	data, err := rows(q, query, args...)
	if err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return nil, missing()
	}
	return data[0], nil
}

func insert(tx *sql.Tx, query string, args ...any) (int64, error) {
	res, err := tx.Exec(query, args...)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func unique(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

func openServer(dir string) (*server, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(filepath.Join(abs, "objects"), 0700); err != nil {
		return nil, err
	}
	path := filepath.ToSlash(filepath.Join(abs, "corona.db"))
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	dsn := (&url.URL{Scheme: "file", Path: path}).String() + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(6)
	if _, err = db.Exec(schema); err != nil {
		closeResource(db)
		return nil, err
	}
	s := &server{
		started:   time.Now(),
		db:        db,
		dir:       abs,
		listeners: make(map[chan update]int64),
		attempts:  make(map[string][]time.Time),
		hashSlots: make(chan struct{}, 3),
		shutdown:  make(chan struct{}),
	}
	return s, nil
}
